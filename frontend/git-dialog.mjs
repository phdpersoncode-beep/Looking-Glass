// Changes, checkpoints, Git initialization, identity setup, and Looking Glass state sync dialog.

export function describeSync(sync) {
  const state = sync?.state || 'disabled';
  const snapshot = sync?.snapshot_path || '.looking-glass/state.sql';
  switch (state) {
    case 'in_sync':
      return {
        badge: 'In sync',
        tone: 'ok',
        summary: `Synced with ${snapshot} · Git hooks active (pre-commit, post-merge, post-checkout).`,
      };
    case 'no_database':
      return {
        badge: 'Ready',
        tone: 'ok',
        summary: `Ready to track ${snapshot} · Git hooks active (pre-commit, post-merge, post-checkout).`,
      };
    case 'local_ahead':
      return {
        badge: 'Local changes',
        tone: 'info',
        summary: `Local Looking Glass state is newer than ${snapshot}. The next Git commit or checkpoint exports it automatically.`,
      };
    case 'snapshot_ahead':
      return {
        badge: 'Snapshot updated',
        tone: 'warn',
        summary: `Git updated ${snapshot}. Reload to apply it without restarting Looking Glass (saves a local backup first).`,
      };
    case 'diverged':
      return {
        badge: 'Diverged',
        tone: 'conflict',
        summary: `Both local Looking Glass state and ${snapshot} changed independently. Choose which version to keep.`,
      };
    case 'needs_enable':
      return {
        badge: 'Hooks off',
        tone: 'warn',
        summary: `This repository tracks ${snapshot}, but Git hooks are not installed on this clone yet.`,
      };
    default:
      return {
        badge: 'Off',
        tone: 'muted',
        summary: `Track discussions, reviews, tasks, and bookmarks in ${snapshot} with automatic pre-commit and post-merge/checkout hooks. Tokens and uploads stay ignored.`,
      };
  }
}

export function defaultIncludeState(sync) {
  if (!sync?.database_exists) return false;
  if (!sync.enabled) return false;
  if (sync.state === 'diverged' || sync.state === 'snapshot_ahead') return false;
  return sync.state === 'local_ahead' || !sync.tracked_snapshot;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function createGitDialog(dialog, {api, isDirty, onBaselineRefresh, onStateReload, notify}) {
  const errorBox = dialog.querySelector('#git-error');
  const setupHost = dialog.querySelector('#git-setup');
  const identityHost = dialog.querySelector('#git-identity');
  const syncHost = dialog.querySelector('#git-sync');
  const changesSection = dialog.querySelector('#git-changes-section');
  const filesHost = dialog.querySelector('#git-files');
  const stateRow = dialog.querySelector('#checkpoint-state-row');
  const includeState = dialog.querySelector('#checkpoint-include-state');
  const inspectButton = dialog.querySelector('#inspect-diff');
  const diffHost = dialog.querySelector('#git-diff');
  const checkpointName = dialog.querySelector('#checkpoint-name');
  const checkpointButton = dialog.querySelector('#checkpoint');

  let busy = false;
  let lastStatus = null;

  function setError(message = '') {
    errorBox.textContent = message;
  }

  function selectedPaths() {
    return [...filesHost.querySelectorAll('input:checked')].map(input => input.value);
  }

  async function runAction(fn) {
    if (busy) return;
    busy = true;
    setError('');
    try {
      await fn();
    } catch (error) {
      setError(error.message || 'Git action failed.');
    } finally {
      busy = false;
    }
  }

  function renderSetup(status) {
    setupHost.replaceChildren();
    setupHost.hidden = status.repository;
    if (status.repository) return;

    setupHost.append(el('p', 'git-section-title', 'This workspace has no Git repository.'));
    let nameInput = null;
    let emailInput = null;
    if (!status.identity?.configured) {
      const row = el('div', 'git-identity-fields');
      const nameWrap = el('label');
      nameWrap.textContent = 'Git name (optional)';
      nameInput = el('input');
      nameInput.type = 'text';
      nameInput.id = 'git-init-name';
      nameInput.placeholder = 'Your Name';
      nameInput.value = status.identity?.name || '';
      nameWrap.append(nameInput);

      const emailWrap = el('label');
      emailWrap.textContent = 'Git email (optional)';
      emailInput = el('input');
      emailInput.type = 'email';
      emailInput.id = 'git-init-email';
      emailInput.placeholder = 'you@example.com';
      emailInput.value = status.identity?.email || '';
      emailWrap.append(emailInput);

      row.append(nameWrap, emailWrap);
      setupHost.append(row);
    }

    const syncOption = el('label', 'git-state-option');
    const syncCheck = el('input');
    syncCheck.type = 'checkbox';
    syncCheck.id = 'git-init-sync';
    syncCheck.checked = true;
    const syncText = el('span');
    syncText.append('Enable Git sync for Looking Glass state (', el('code', '', '.looking-glass/state.sql'), ')');
    syncOption.append(syncCheck, syncText);

    const initButton = el('button', 'primary', 'Initialize Git in this directory');
    initButton.type = 'button';
    initButton.id = 'git-init-button';
    initButton.onclick = () => runAction(async () => {
      const payload = {enable_sync: syncCheck.checked};
      const name = nameInput?.value.trim() || '';
      const email = emailInput?.value.trim() || '';
      if (name || email) {
        if (!name || !email) throw new Error('Enter both a Git name and email address, or leave both blank.');
        payload.name = name;
        payload.email = email;
      }
      await api('git/init', 'POST', payload);
      await refresh();
      await onBaselineRefresh?.();
      notify?.(syncCheck.checked ? 'Git initialized with Looking Glass sync' : 'Git initialized');
    });

    const note = el('p', 'muted', 'Private tokens, live SQLite files, backups, and uploads always stay ignored.');
    setupHost.append(syncOption, el('div', 'git-inline-actions'), note);
    setupHost.querySelector('.git-inline-actions').append(initButton);
  }

  function renderIdentity(status) {
    identityHost.replaceChildren();
    const show = status.repository && !status.identity?.configured;
    identityHost.hidden = !show;
    if (!show) return;

    const form = el('form', 'git-identity-form');
    form.append(
      el('div', 'git-section-head', 'Git author identity'),
      el('p', 'muted', 'Configure a name and email for commits in this repository.'),
    );
    const fields = el('div', 'git-identity-fields');
    const nameWrap = el('label');
    nameWrap.textContent = 'Name';
    const nameInput = el('input');
    nameInput.type = 'text';
    nameInput.id = 'git-identity-name';
    nameInput.placeholder = 'Your Name';
    nameInput.value = status.identity?.name || '';
    nameInput.required = true;
    nameWrap.append(nameInput);

    const emailWrap = el('label');
    emailWrap.textContent = 'Email';
    const emailInput = el('input');
    emailInput.type = 'email';
    emailInput.id = 'git-identity-email';
    emailInput.placeholder = 'you@example.com';
    emailInput.value = status.identity?.email || '';
    emailInput.required = true;
    emailWrap.append(emailInput);

    fields.append(nameWrap, emailWrap);
    const saveButton = el('button', '', 'Save identity');
    saveButton.type = 'submit';
    saveButton.id = 'git-identity-save';
    const actions = el('div', 'git-inline-actions');
    actions.append(saveButton);
    form.append(fields, actions);
    form.onsubmit = event => {
      event.preventDefault();
      runAction(async () => {
        await api('git/identity', 'POST', {name: nameInput.value, email: emailInput.value});
        await refresh();
        notify?.('Git identity saved for this repository');
      });
    };
    identityHost.append(form);
  }

  function renderSync(status) {
    syncHost.replaceChildren();
    syncHost.hidden = !status.repository;
    if (!status.repository) return;

    const sync = status.sync || {};
    const info = describeSync(sync);
    syncHost.dataset.tone = info.tone;

    const header = el('div', 'git-sync-header');
    const titleGroup = el('div', 'git-sync-title');
    const badge = el('span', 'git-sync-badge', info.badge);
    badge.dataset.tone = info.tone;
    titleGroup.append(el('strong', '', 'Looking Glass Git sync'), badge);
    const toggle = el('button', sync.enabled ? '' : 'primary',
      sync.enabled ? 'Disable' : (sync.state === 'needs_enable' ? 'Enable hooks on this clone' : 'Enable Git sync'));
    toggle.type = 'button';
    toggle.id = sync.enabled ? 'git-sync-disable' : 'git-sync-enable';
    toggle.onclick = () => runAction(async () => {
      if (sync.enabled) {
        await api('git/sync/disable', 'POST', {});
        await refresh();
        notify?.('Looking Glass Git sync disabled');
      } else {
        const result = await api('git/sync/enable', 'POST', {});
        if (result.action_taken === 'restored') await onStateReload?.(result.state_generation, {notifyUser: false});
        await refresh();
        notify?.(result.action_taken === 'restored'
          ? 'Git sync enabled and workspace reloaded from snapshot'
          : result.action_taken === 'diverged'
            ? 'Git sync enabled — choose how to resolve diverged state'
            : 'Git sync enabled (.looking-glass/state.sql)');
      }
    });
    header.append(titleGroup, toggle);

    const summary = el('p', 'muted', info.summary);
    syncHost.append(header, summary);

    const actions = el('div', 'git-inline-actions');
    if (sync.enabled && sync.state === 'local_ahead') {
      const exportBtn = el('button', '', 'Export now');
      exportBtn.type = 'button';
      exportBtn.id = 'git-sync-export';
      exportBtn.onclick = () => runAction(async () => {
        await api('git/sync/export', 'POST', {});
        await refresh();
        notify?.('Exported .looking-glass/state.sql');
      });
      actions.append(exportBtn);
    } else if (sync.state === 'snapshot_ahead' || (sync.state === 'needs_enable' && sync.sync_state === 'snapshot_ahead')) {
      const restoreBtn = el('button', 'primary', 'Reload from snapshot');
      restoreBtn.type = 'button';
      restoreBtn.id = 'git-sync-restore';
      restoreBtn.onclick = () => runAction(async () => {
        const result = await api('git/sync/restore', 'POST', {});
        await onStateReload?.(result.state_generation, {notifyUser: false});
        await refresh();
        notify?.('Reloaded Looking Glass state from Git snapshot');
      });
      actions.append(restoreBtn);
    } else if (sync.state === 'diverged') {
      const keepLocal = el('button', '', 'Keep local state (export)');
      keepLocal.type = 'button';
      keepLocal.id = 'git-sync-prefer-local';
      keepLocal.onclick = () => runAction(async () => {
        await api('git/sync', 'POST', {prefer: 'local'});
        await refresh();
        notify?.('Exported local Looking Glass state to .looking-glass/state.sql');
      });
      const useSnapshot = el('button', 'primary', 'Use Git snapshot (backup & reload)');
      useSnapshot.type = 'button';
      useSnapshot.id = 'git-sync-prefer-snapshot';
      useSnapshot.onclick = () => runAction(async () => {
        const result = await api('git/sync', 'POST', {prefer: 'snapshot'});
        await onStateReload?.(result.state_generation, {notifyUser: false});
        await refresh();
        notify?.('Loaded Git snapshot (saved local backup)');
      });
      actions.append(keepLocal, useSnapshot);
    }
    if (actions.children.length) syncHost.append(actions);
  }

  function renderFiles(status) {
    changesSection.hidden = !status.repository;
    filesHost.replaceChildren();
    diffHost.textContent = '';
    if (!status.repository) {
      stateRow.hidden = true;
      includeState.checked = false;
      checkpointButton.disabled = true;
      inspectButton.disabled = true;
      return;
    }
    if (!status.files.length) {
      filesHost.textContent = 'No changes on disk.';
    } else {
      status.files.forEach(file => {
        const label = el('label', 'git-file');
        const check = el('input');
        check.type = 'checkbox';
        check.value = file.path;
        const text = el('span', '', file.status + '  ' + file.path);
        label.append(check, text);
        filesHost.append(label);
      });
    }
    const showStateOption = Boolean((status.sync?.enabled || status.sync?.tracked_snapshot) && status.sync?.database_exists);
    stateRow.hidden = !showStateOption;
    includeState.checked = showStateOption && defaultIncludeState(status.sync);
    checkpointButton.disabled = !status.repository;
    inspectButton.disabled = !status.files.length;
  }

  async function refresh() {
    setError('');
    const status = await api('git');
    lastStatus = status;
    renderSetup(status);
    renderIdentity(status);
    renderSync(status);
    renderFiles(status);
    return status;
  }

  async function open() {
    await refresh();
    if (!dialog.open) dialog.showModal();
  }

  inspectButton.onclick = () => runAction(async () => {
    const result = await api('git/diff', 'POST', {paths: selectedPaths()});
    diffHost.textContent = result.diff;
  });

  checkpointButton.onclick = () => runAction(async () => {
    const paths = selectedPaths();
    const withState = !stateRow.hidden && includeState.checked;
    if (paths.some(path => isDirty?.(path))) {
      throw new Error('Save your edits in the selected files before checkpointing.');
    }
    const result = await api('git/checkpoint', 'POST', {
      paths,
      message: checkpointName.value,
      include_state: withState,
    });
    checkpointName.value = '';
    await onBaselineRefresh?.();
    dialog.close();
    notify?.('Checkpoint ' + result.commit.slice(0, 8) + ' created');
  });

  return {open, refresh, status: () => lastStatus};
}
