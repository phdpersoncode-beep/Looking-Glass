import test from 'node:test';
import assert from 'node:assert/strict';
import {describeSync, defaultIncludeState} from '../frontend/git-dialog.mjs';

test('describeSync maps every Git sync state to clear badge and tone', () => {
  assert.deepEqual(describeSync({state: 'disabled'}).badge, 'Off');
  assert.equal(describeSync({state: 'disabled'}).tone, 'muted');

  const ok = describeSync({state: 'in_sync', snapshot_path: '.looking-glass/state.sql'});
  assert.equal(ok.badge, 'In sync');
  assert.equal(ok.tone, 'ok');
  assert.match(ok.summary, /pre-commit, post-merge, post-checkout/);

  const ahead = describeSync({state: 'local_ahead'});
  assert.equal(ahead.badge, 'Local changes');
  assert.equal(ahead.tone, 'info');

  const pulled = describeSync({state: 'snapshot_ahead'});
  assert.equal(pulled.badge, 'Snapshot updated');
  assert.equal(pulled.tone, 'warn');

  const diverged = describeSync({state: 'diverged'});
  assert.equal(diverged.badge, 'Diverged');
  assert.equal(diverged.tone, 'conflict');

  const clone = describeSync({state: 'needs_enable'});
  assert.equal(clone.badge, 'Hooks off');
  assert.equal(clone.tone, 'warn');
});

test('defaultIncludeState checks Looking Glass state only when sync is enabled and exportable', () => {
  assert.equal(defaultIncludeState(null), false);
  assert.equal(defaultIncludeState({enabled: false, database_exists: true, state: 'local_ahead'}), false);
  assert.equal(defaultIncludeState({enabled: true, database_exists: false, state: 'no_database'}), false);
  assert.equal(defaultIncludeState({enabled: true, database_exists: true, tracked_snapshot: true, state: 'in_sync'}), false);
  assert.equal(defaultIncludeState({enabled: true, database_exists: true, tracked_snapshot: true, state: 'diverged'}), false);
  assert.equal(defaultIncludeState({enabled: true, database_exists: true, tracked_snapshot: false, state: 'diverged'}), false);
  assert.equal(defaultIncludeState({enabled: true, database_exists: true, tracked_snapshot: false, state: 'snapshot_ahead'}), false);
  assert.equal(defaultIncludeState({enabled: true, database_exists: true, tracked_snapshot: true, state: 'local_ahead'}), true);
  assert.equal(defaultIncludeState({enabled: true, database_exists: true, tracked_snapshot: false, state: 'in_sync'}), true);
});
