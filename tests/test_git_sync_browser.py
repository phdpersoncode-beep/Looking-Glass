"""End-to-end browser verification of Git setup, state sync, checkpoints, and live reload."""
import os
import subprocess
import threading
from contextlib import closing

import pytest
from werkzeug.serving import make_server

from looking_glass import database
from looking_glass.app import create_app
from looking_glass.workspace import Workspace
from test_requested_features import open_file


pytestmark = [pytest.mark.browser, pytest.mark.skipif(
    not os.environ.get('LOOKING_GLASS_BROWSER'), reason='Set LOOKING_GLASS_BROWSER')]


def git(root, *args):
    return subprocess.check_output(['git', '-C', str(root), *args], text=True).strip()


@pytest.mark.parametrize('engine', ['chromium', 'firefox'])
def test_git_init_sync_checkpoint_and_live_reload_in_browser(tmp_path, browser_pool, engine):
    from playwright.sync_api import expect

    root = tmp_path / 'workspace'
    root.mkdir()
    (root / 'notes.md').write_text('# Notes\n\nTarget passage for Git sync.\n', encoding='utf-8')

    # Prepare a second snapshot representing a colleague's pushed update on another machine.
    other = tmp_path / 'colleague'
    other.mkdir()
    (other / 'notes.md').write_text('# Notes\n\nTarget passage for Git sync.\n', encoding='utf-8')
    other_ws = Workspace(other)
    other_file = other_ws.read('notes.md')
    start = other_file['content'].index('Target passage')
    other_ws.create_thread('notes.md', start, start + len('Target passage'),
                           'Pulled question from colleague', 'Colleague', other_file['version'])
    board = other_ws.tasks.read()
    other_ws.tasks.mutate(dict(action='create', revision=board['revision'],
                               title='Pulled task card', status='backlog', author='Colleague'))
    pulled_sql, _ = database.dump_text(other)

    app = create_app(root)
    server = make_server('127.0.0.1', 0, app, threaded=True)
    worker = threading.Thread(target=server.serve_forever, kwargs={'poll_interval': 0.02}, daemon=True)
    worker.start()
    try:
        with closing(browser_pool(engine).new_context(viewport={'width': 1360, 'height': 900})) as context:
            page = context.new_page()
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(f'http://127.0.0.1:{server.server_port}')
            open_file(page, 'notes.md')

            # 1. Initialize Git + enable Looking Glass state sync directly from the dialog.
            page.locator('#git-open').click()
            expect(page.locator('#git-dialog')).to_be_visible()
            expect(page.locator('#git-setup')).to_be_visible()
            if page.locator('#git-init-name').is_visible():
                page.locator('#git-init-name').fill('Browser Tester')
                page.locator('#git-init-email').fill('tester@example.invalid')
            expect(page.locator('#git-init-sync')).to_be_checked()
            page.locator('#git-init-button').click()

            expect(page.locator('#git-setup')).to_be_hidden()
            expect(page.locator('#git-sync')).to_be_visible()
            expect(page.locator('#git-sync .git-sync-badge')).to_have_text('In sync')
            assert (root / '.looking-glass' / '.gitignore').is_file()
            assert (root / '.looking-glass' / 'state.sql').is_file()

            # Ensure Git identity exists even when global config was already set in the container.
            if page.locator('#git-identity').is_visible():
                page.locator('#git-identity-name').fill('Browser Tester')
                page.locator('#git-identity-email').fill('tester@example.invalid')
                page.locator('#git-identity-save').click()
                expect(page.locator('#git-identity')).to_be_hidden()

            # Verify dark theme + narrow layout render without overflow errors.
            page.locator('#git-dialog [data-close]').click()
            page.locator('#theme').click()
            page.locator('#git-open').click()
            expect(page.locator('#git-sync')).to_be_visible()
            page.locator('#git-dialog [data-close]').click()

            # 2. Add a local comment, then create a checkpoint including notes.md + Looking Glass state.
            ws = app.extensions['workspace']
            file = ws.read('notes.md')
            pos = file['content'].index('Target passage')
            ws.create_thread('notes.md', pos, pos + len('Target passage'),
                             'Local discussion before checkpoint', 'Human', file['version'])
            expect(page.locator('.thread')).to_contain_text('Local discussion before checkpoint')

            page.locator('#git-open').click()
            expect(page.locator('#git-sync .git-sync-badge')).to_have_text('Local changes')
            expect(page.locator('#checkpoint-include-state')).to_be_checked()
            page.locator('#git-files input[value="notes.md"]').check()
            page.locator('#checkpoint-name').fill('Checkpoint notes and state')
            page.locator('#checkpoint').click()
            expect(page.locator('#git-dialog')).to_be_hidden()

            committed = set(git(root, 'show', '--pretty=', '--name-only', 'HEAD').splitlines())
            assert 'notes.md' in committed
            assert '.looking-glass/state.sql' in committed
            assert '.looking-glass/.gitignore' in committed
            assert '.looking-glass/token' not in committed
            assert '.looking-glass/state.sqlite3' not in committed

            # 3. Simulate `git pull` updating .looking-glass/state.sql on disk -> UI shows Snapshot updated,
            #    and clicking "Reload from snapshot" live-reloads threads & tasks without restarting!
            (root / '.looking-glass' / 'state.sql').write_text(pulled_sql, encoding='utf-8')
            page.locator('#git-open').click()
            expect(page.locator('#git-sync .git-sync-badge')).to_have_text('Snapshot updated')
            page.locator('#git-sync-restore').click()
            expect(page.locator('#git-sync .git-sync-badge')).to_have_text('In sync')
            page.locator('#git-dialog [data-close]').click()

            expect(page.locator('.thread')).to_contain_text('Pulled question from colleague')
            page.locator('#tasks-open').click()
            expect(page.locator('.task-card')).to_contain_text('Pulled task card')

            # 4. Also verify background live reload when a post-merge hook hits /api/git/sync/restore
            #    while the browser is open on the Tasks tab (without clicking anything in the UI!).
            ws.tasks.mutate(dict(action='create', revision=ws.tasks.read()['revision'],
                                 title='Unsaved before revert', status='backlog', author='Human'))
            expect(page.locator('.task-card', has_text='Unsaved before revert')).to_be_visible()
            # Restore back to pulled_sql via API (simulating post-merge hook on another process).
            resp = app.test_client().post(
                '/api/git/sync/restore',
                headers={'X-Looking-Glass-Token': ws.token},
                json={'force': True},
            )
            assert resp.status_code == 200
            # Even though restored board revision is lower, live reload refreshes the open Tasks tab!
            expect(page.locator('.task-card', has_text='Unsaved before revert')).to_have_count(0)
            expect(page.locator('.task-card', has_text='Pulled task card')).to_be_visible()

            # 5. Verify divergence resolution UI and narrow viewport layout, then disable cleanly.
            ws.tasks.mutate(dict(action='create', revision=ws.tasks.read()['revision'],
                                 title='Local diverged task', status='backlog', author='Human'))
            (root / '.looking-glass' / 'state.sql').write_text(pulled_sql + '-- external diff\n', encoding='utf-8')
            page.set_viewport_size({'width': 600, 'height': 840})
            page.locator('#git-open').click()
            expect(page.locator('#git-sync .git-sync-badge')).to_have_text('Diverged')
            expect(page.locator('#git-sync-prefer-local')).to_be_visible()
            expect(page.locator('#git-sync-prefer-snapshot')).to_be_visible()
            page.locator('#git-sync-prefer-local').click()
            expect(page.locator('#git-sync .git-sync-badge')).to_have_text('In sync')
            assert 'Local diverged task' in (root / '.looking-glass' / 'state.sql').read_text(encoding='utf-8')

            page.locator('#git-sync-disable').click()
            expect(page.locator('#git-sync .git-sync-badge')).to_have_text('Hooks off')
            expect(page.locator('#git-sync-enable')).to_be_visible()
            assert not errors, errors
    finally:
        server.shutdown()
        worker.join(timeout=5)
        server.server_close()
