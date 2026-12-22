/* The Known Players window: the people you know and every ID they use, in groups, with notes. The list itself is kept by the
   main process (src/known-players/). */
(() => {
  const dialog = document.getElementById('knownPlayersDialog');
  const body = document.getElementById('knownPlayersBody');
  const toasts = document.getElementById('toasts');
  const PAGE = 120, TOAST_MS = 6000;
  const builtinGroups = { korean: 'Korean', foreigner: 'Foreigner' };
  let state = null;
  // Kept while the window is closed, so a game that starts loading never throws away a half-edited player.
  const ui = { tab: 'players', filter: 'all', query: '', selected: null, draft: null,
    /** The player as the draft started from them: what differs is what you changed. */
    base: null, limit: PAGE,
    /** An ID that is typed but not added yet. It counts as a change. */
    typed: '',
    /** How far down the list is scrolled. */
    listTop: 0,
    /** The IDs of one opponent, while you choose whose they are. */
    adding: null, pickQuery: '' };

  const el = (tag, text, parent, className) => {
    const node = document.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = text;
    if (className) node.className = className;
    parent?.append(node);
    return node;
  };
  const button = (label, action, parent, className = 'button secondary') => {
    const node = el('button', label, parent, className);
    node.type = 'button'; node.onclick = action; return node;
  };
  const key = value => String(value || '').trim().normalize('NFKC').toLocaleLowerCase().replace(/̇/g, '');
  const isBarcode = value => /^[Il1]+$/.test(String(value).trim());
  /** The avatar letter: the first letter or digit of the nickname ("-=MesSi=-" shows M), not punctuation. */
  const initial = name => (String(name || '').match(/[\p{L}\p{N}]/u)?.[0] || '?').toLocaleUpperCase();
  const plural = (n, one, many = one + 's') => n.toLocaleString() + ' ' + (n === 1 ? one : many);
  const byNickname = (a, b) => a.nickname.localeCompare(b.nickname, undefined, { sensitivity: 'base' });
  const groupName = id => builtinGroups[id] || state.groups.find(group => group.id === id)?.name || 'Ungrouped';
  const groupTone = id => id === 'korean' ? 'terran' : id === 'foreigner' ? 'protoss' : id ? 'zerg' : 'none';
  // What went wrong in the main process, without Electron's "Error invoking remote method" in front.
  const reason = error => String(error?.message || error).replace(/^Error invoking remote method '[^']*': (\w*Error: )?/, '');

  function toast(message, kind, title = 'Known Players') {
    const item = el('div', undefined, toasts, 'toast ' + kind);
    item.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    el('div', title, item, 'toast-title'); el('div', message, item, 'toast-copy');
    // Shown again each time, to be above a dialog that was opened since.
    if (toasts.matches(':popover-open')) toasts.hidePopover();
    toasts.showPopover();
    setTimeout(() => { item.remove(); if (!toasts.childElementCount) toasts.hidePopover(); }, TOAST_MS);
  }
  function confirmed(title, message, label, keep = 'Cancel', look = 'button danger') {
    return new Promise(resolve => {
      const ask = el('dialog', undefined, document.body, 'confirmation');
      ask.setAttribute('aria-label', title);
      el('h2', title, ask); el('p', message, ask);
      const actions = el('div', undefined, ask, 'dialog-actions');
      let accepted = false;
      const cancel = button(keep, () => ask.close(), actions);
      button(label, () => { accepted = true; ask.close(); }, actions, look);
      ask.onclose = () => { ask.remove(); resolve(accepted); };
      ask.showModal(); cancel.focus();
    });
  }
  async function change(command, value) {
    try { state = await window.buddy.knownPlayers(command, value); rebase(); if (dialog.open) render(); return true; }
    catch (error) { toast(reason(error), 'error'); return false; }
  }

  // ---------- players ----------
  const ownersByName = () => {
    const map = new Map();
    for (const player of state.players) for (const name of player.names) map.set(key(name), [...map.get(key(name)) || [], player]);
    return map;
  };
  const draftOf = player => ({ id: player.id, nickname: player.nickname, group: player.group, names: [...player.names], note: player.note });
  const sameDraft = (a, b) => a.nickname.trim() === b.nickname.trim() && (a.group || null) === (b.group || null) && a.note.trim() === b.note.trim()
    && a.names.length === b.names.length && a.names.every((name, index) => name === b.names[index]);
  const original = () => state.players.find(item => item.id === ui.selected) || null;
  const isDirty = () => {
    const draft = ui.draft;
    if (!draft) return false;
    if (ui.typed.trim()) return true;
    return ui.base ? !sameDraft(draft, ui.base) : Boolean(draft.nickname.trim() || draft.names.length || draft.note.trim());
  };
  /** The player can have been changed in the Repalyzer meanwhile: the draft takes that over, and keeps what you changed. */
  function rebase() {
    const { draft, base } = ui, saved = original();
    if (!draft || !base || !saved) return;
    const now = draftOf(saved), has = (names, name) => names.some(item => key(item) === key(name));
    for (const field of ['nickname', 'group', 'note']) if ((draft[field] || '').trim() === (base[field] || '').trim()) draft[field] = now[field];
    const removed = base.names.filter(name => !has(draft.names, name)), added = draft.names.filter(name => !has(base.names, name));
    draft.names = [...now.names.filter(name => !has(removed, name)), ...added.filter(name => !has(now.names, name))];
    ui.base = now;
  }
  function choose(id, seed) {
    const player = state.players.find(item => item.id === id);
    ui.tab = 'players'; ui.adding = null; ui.typed = '';
    ui.selected = player || id === 'new' ? id : null;
    ui.draft = player ? draftOf(player) : id === 'new' ? { id: null, nickname: '', group: null, names: [], note: '', ...seed } : null;
    ui.base = player ? draftOf(player) : null;
  }
  /** Shows another player (none without an id); changes that are not saved are only dropped when you say so. */
  async function select(id, seed) {
    const same = id !== 'new' && id === ui.selected;
    if (!same && isDirty() && !await confirmed('Discard your changes?', 'What you changed' + (ui.draft.nickname.trim() ? ' for ' + ui.draft.nickname.trim() : '') + ' is not saved yet.', 'Discard changes', 'Keep editing')) return;
    const fromList = document.activeElement?.classList.contains('kp-row');
    if (same) { ui.tab = 'players'; ui.adding = null; } else choose(id, seed);
    render();
    if (fromList) body.querySelector('.kp-row[aria-current]')?.focus({ preventScroll: true });
  }

  function renderPlayers(panel) {
    const split = el('div', undefined, panel, 'kp-split' + (ui.selected ? ' has-selection' : ''));
    const side = el('div', undefined, split, 'kp-side');
    const head = el('div', undefined, side, 'kp-side-head');
    const search = el('input', undefined, head, 'kp-search'); search.type = 'search'; search.value = ui.query;
    search.placeholder = 'Search by name'; search.setAttribute('aria-label', 'Search players by nickname or ID');
    button('New player', () => select('new'), head, 'button');

    const chips = el('div', undefined, side, 'kp-chips'); chips.setAttribute('role', 'group'); chips.setAttribute('aria-label', 'Filter by group');
    const counts = new Map();
    for (const player of state.players) counts.set(player.group || 'none', (counts.get(player.group || 'none') || 0) + 1);
    const filters = [['all', 'All'], ...Object.entries(builtinGroups), ...state.groups.map(group => [group.id, group.name]), ['none', 'Ungrouped']]
      .map(([id, label]) => [id, label, id === 'all' ? state.players.length : counts.get(id) || 0])
      .filter(([id, , count]) => id === 'all' || id === ui.filter || count > 0);
    for (const [id, label, count] of filters) {
      const chip = button(label + ' ', () => { ui.filter = id; ui.limit = PAGE; ui.listTop = 0; render(); }, chips, 'kp-chip' + (ui.filter === id ? ' active' : ''));
      chip.setAttribute('aria-pressed', String(ui.filter === id)); el('span', String(count), chip, 'kp-count');
    }
    const summary = el('div', undefined, side, 'kp-muted kp-summary');
    const list = el('div', undefined, side, 'kp-list');
    list.onscroll = () => { if (list.isConnected) ui.listTop = list.scrollTop; };

    const show = () => {
      list.replaceChildren();
      const typed = search.value.trim(), needle = key(typed);
      const rows = state.players.filter(player => (ui.filter === 'all' || (player.group || 'none') === ui.filter)
        && (!needle || key([player.nickname, ...player.names].join(' ')).includes(needle))).sort(byNickname);
      summary.textContent = plural(rows.length, 'player');
      for (const player of rows.slice(0, ui.limit)) {
        const row = button(undefined, () => select(player.id), list, 'kp-row');
        if (player.id === ui.selected) row.setAttribute('aria-current', 'true');
        el('span', initial(player.nickname), row, 'kp-avatar tone-' + groupTone(player.group));
        const text = el('span', undefined, row, 'kp-row-text');
        const line = el('span', undefined, text, 'kp-row-name');
        el('span', player.nickname, line, 'kp-row-nick');
        if (state.me === player.id) el('span', 'You', line, 'kp-badge me');
        el('span', groupName(player.group) + ' · ' + plural(player.names.length, 'ID'), text, 'kp-row-sub');
      }
      if (rows.length > ui.limit) button('Show ' + Math.min(PAGE, rows.length - ui.limit) + ' more', () => { ui.limit += PAGE; show(); }, list, 'button ghost kp-more');
      if (!rows.length) {
        const empty = el('div', undefined, list, 'kp-empty small');
        el('p', needle ? 'No player matches "' + typed + '".' : 'No players in this group yet.', empty);
        if (needle) button('Create "' + typed + '"', () => select('new', { nickname: typed, names: isBarcode(typed) ? [] : [typed] }), empty);
      }
    };
    search.oninput = () => { ui.query = search.value; ui.limit = PAGE; show(); };
    show();
    list.scrollTop = ui.listTop;

    const pane = el('div', undefined, split, 'kp-detail');
    if (ui.draft) { renderEditor(pane); return; }
    const empty = el('div', undefined, pane, 'kp-empty');
    el('h3', 'Pick a player to edit', empty);
    el('p', 'Known Players tie the IDs people play on to the person behind them. When one of them is your opponent, their card shows who it is, with your note.', empty);
    el('p', 'To add someone you just met, press "Add to Known Players" on their card.', empty);
  }

  function renderEditor(pane) {
    const draft = ui.draft, saved = original(), owners = ownersByName();
    button('← All players', () => void select(null), pane, 'button ghost kp-back');
    const form = el('form', undefined, pane, 'kp-form'); form.noValidate = true;
    const heading = el('div', undefined, form, 'kp-form-head');
    el('h3', saved ? 'Edit player' : 'New player', heading);
    if (saved) {
      const mine = state.me === saved.id;
      const me = button(mine ? 'This is me ✓' : 'This is me', () => void change('this-is-me', mine ? null : saved.id), heading, 'button' + (mine ? '' : ' secondary'));
      me.setAttribute('aria-pressed', String(mine));
      me.title = 'Any of these IDs in a game is you, and the other player is the opponent.';
    }
    const grid = el('div', undefined, form, 'kp-fields');
    const nickname = el('input', undefined, el('label', 'Nickname', grid)); nickname.maxLength = 80; nickname.value = draft.nickname; nickname.placeholder = 'How you know them';
    const group = el('select', undefined, el('label', 'Group', grid));
    for (const [id, name] of [['', 'Ungrouped'], ...Object.entries(builtinGroups), ...state.groups.map(item => [item.id, item.name])]) group.add(new Option(name, id));
    group.value = draft.group || '';

    const namesBox = el('div', undefined, form, 'kp-names');
    el('span', 'IDs', namesBox, 'kp-label');
    el('p', 'Every ID this person has played on. One of them on the opponent\'s Battle.net account is enough. Upper and lower case count as the same.', namesBox, 'kp-help');
    const chipBox = el('div', undefined, namesBox, 'kp-namechips');
    const addRow = el('div', undefined, namesBox, 'kp-addname');
    const nameInput = el('input', undefined, addRow); nameInput.placeholder = 'Add an ID, then press Enter'; nameInput.setAttribute('aria-label', 'Add an ID'); nameInput.maxLength = 500; nameInput.value = ui.typed;
    button('Add', () => addNames(nameInput.value), addRow);
    const sharing = el('p', undefined, namesBox, 'kp-hint kp-sharing');
    const hint = el('p', undefined, namesBox, 'kp-hint'); hint.setAttribute('role', 'status');

    /** Who else has this ID. While two players have it, it recognizes neither. */
    const sharedWith = name => (owners.get(key(name)) || []).filter(player => player.id !== draft.id);
    const drawNames = () => {
      chipBox.replaceChildren();
      const shared = draft.names.filter(name => sharedWith(name).length);
      sharing.hidden = !shared.length;
      sharing.textContent = shared.map(name => '"' + name + '" is also an ID of ' + sharedWith(name).map(player => player.nickname).join(', ') + '.').join(' ') + ' While two players have the same ID, it recognizes neither of them.';
      if (!draft.names.length) el('span', 'No IDs yet. A player without IDs is never recognized.', chipBox, 'kp-muted');
      for (const name of draft.names) {
        const chip = el('span', undefined, chipBox, 'kp-namechip' + (shared.includes(name) ? ' shared' : ''));
        el('span', name, chip, 'kp-namechip-text');
        const remove = button('×', () => { draft.names = draft.names.filter(item => item !== name); drawNames(); refresh(); }, chip, 'kp-namechip-remove');
        remove.setAttribute('aria-label', 'Remove ' + name);
      }
    };
    /** False when some of it cannot be used; the hint says why. */
    function addNames(raw) {
      const problems = [];
      for (const part of String(raw).split(/[\r\n,;]+/).map(value => value.trim()).filter(Boolean)) {
        if (isBarcode(part)) problems.push('"' + part + '" is a barcode name (only I, l and 1) and cannot identify anyone.');
        else if (part.length > 120) problems.push('"' + part.slice(0, 20) + '…" is longer than 120 characters.');
        else if (draft.names.some(name => key(name) === key(part))) problems.push('"' + part + '" is already on the list.');
        else draft.names.push(part);
      }
      nameInput.value = ''; ui.typed = '';
      hint.textContent = problems.join(' ');
      drawNames(); refresh(); nameInput.focus();
      return !problems.length;
    }
    nameInput.onkeydown = event => { if (event.key === 'Enter' || event.key === ',') { event.preventDefault(); if (nameInput.value.trim()) addNames(nameInput.value); } };
    nameInput.oninput = () => { ui.typed = nameInput.value; refresh(); };
    nameInput.onpaste = event => {
      const text = event.clipboardData?.getData('text') || '';
      if (/[\r\n,;]/.test(text)) { event.preventDefault(); addNames(text); }
    };

    const note = el('textarea', undefined, el('label', 'Note', form)); note.rows = 3; note.maxLength = 2000; note.value = draft.note;
    note.placeholder = 'Optional: playstyle, clan, where you met. Shown on their card when you play them.';

    const footer = el('div', undefined, form, 'kp-footer');
    const status = el('span', undefined, footer, 'kp-status'); status.setAttribute('role', 'status');
    const save = button('Save player', () => form.requestSubmit(), footer, 'button');
    const discard = button(saved ? 'Discard changes' : 'Cancel', () => { choose(saved?.id); render(); }, footer, 'button ghost');
    if (saved) button('Delete player', async () => {
      if (!await confirmed('Delete this Known Player?', saved.nickname + ' will be removed from your list.', 'Delete')) return;
      ui.selected = null; ui.draft = null; ui.base = null;
      await change('remove', saved.id);
    }, footer, 'button danger');

    function refresh() {
      const dirty = isDirty();
      const valid = Boolean(draft.nickname.trim());
      status.textContent = !valid && dirty ? 'A nickname is required.' : dirty ? 'Unsaved changes' : saved ? 'All changes saved' : '';
      status.classList.toggle('dirty', dirty && valid);
      discard.hidden = Boolean(saved) && !dirty;
      save.disabled = !dirty || !valid;
    }
    nickname.oninput = () => { draft.nickname = nickname.value; refresh(); };
    group.onchange = () => { draft.group = group.value || null; refresh(); };
    note.oninput = () => { draft.note = note.value; refresh(); };
    form.onsubmit = async event => {
      event.preventDefault();
      if (nameInput.value.trim() && !addNames(nameInput.value)) return;
      if (save.disabled) return;
      // While you type, a change made in the Repalyzer is not shown yet.
      try { state = await window.buddy.knownPlayers('read'); } catch (error) { toast(reason(error), 'error'); return; }
      rebase();
      const before = new Set(state.players.map(player => player.id)), name = draft.nickname.trim();
      // IDs you just gave this player that someone else has.
      const now = ownersByName(), others = id => (now.get(key(id)) || []).filter(player => player.id !== saved?.id);
      const taken = draft.names.filter(id => !isBarcode(id) && others(id).length && !ui.base?.names.some(old => key(old) === key(id)));
      const values = { id: saved?.id, nickname: name, group: draft.group, names: [...draft.names], note: draft.note };
      const move = taken.length > 0 && await confirmed('Move ' + (taken.length === 1 ? 'this ID' : 'these IDs') + ' to ' + name + '?',
        taken.map(id => '"' + id + '" is an ID of ' + others(id).map(player => player.nickname).join(', ') + '.').join(' ') + ' If both keep it, it recognizes neither of them.', 'Move to ' + name, 'Leave it with both', 'button');
      if (!await change('upsert', values)) { if (dialog.open) render(); return; }
      const id = saved?.id || state.players.find(player => !before.has(player.id))?.id;
      if (move) await change('assign', { id, names: taken });
      choose(id);
      if (dialog.open) render();
      toast('Saved ' + name + '.', 'success');
    };
    drawNames(); refresh();
    if (!draft.nickname) nickname.focus();
  }

  // ---------- whose IDs are these: opened from the opponent card, every link chosen by you ----------
  function renderAdding(panel) {
    const { name, names } = ui.adding;
    const card = el('section', undefined, panel, 'kp-review-card');
    el('div', name, card, 'kp-review-name');
    if (!names.length) {
      el('p', 'Every ID on this Battle.net account is a barcode (only I, l and 1). Those names cannot identify anyone, so this player cannot be added.', card, 'kp-help');
      button('Close', () => dialog.close(), el('div', undefined, card, 'kp-actions'));
      return;
    }
    if (names.length > 1 || names[0] !== name) el('span', 'IDs to add from this Battle.net account: ' + names.join(', '), card, 'kp-muted kp-ids');
    el('h4', 'Who is this?', card, 'kp-review-sub');
    const input = el('input', undefined, card); input.type = 'search'; input.placeholder = 'Search your Known Players'; input.value = ui.pickQuery; input.setAttribute('aria-label', 'Search your Known Players');
    const results = el('div', undefined, card, 'kp-picker-results');
    const give = async player => {
      if (!await change('assign', { id: player.id, names })) return;
      dialog.close(); toast('Added ' + plural(names.length, 'ID') + ' to ' + player.nickname + '.', 'success');
    };
    const draw = () => {
      results.replaceChildren();
      const typed = key(input.value);
      let hits = [];
      if (typed) hits = state.players.filter(player => key([player.nickname, ...player.names].join(' ')).includes(typed)).sort(byNickname).slice(0, 6).map(player => ({ player }));
      else {
        // The closest match over all their IDs. It only ranks; you choose.
        const best = new Map();
        for (const id of names) for (const hit of window.KnownMatching.suggest(id, state.players)) {
          if (!best.has(hit.player.id) || best.get(hit.player.id).score < hit.score) best.set(hit.player.id, { ...hit, id });
        }
        hits = [...best.values()].sort((a, b) => b.score - a.score).slice(0, 4);
        if (hits.length) el('span', 'Similar names. You choose.', results, 'kp-label small');
      }
      for (const { player, reason: why, id, via } of hits) {
        const item = button(undefined, () => void give(player), results, 'kp-pick');
        el('span', initial(player.nickname), item, 'kp-avatar small tone-' + groupTone(player.group));
        const text = el('span', undefined, item, 'kp-pick-text');
        const line = el('span', undefined, text, 'kp-row-name');
        el('span', player.nickname, line, 'kp-row-nick'); el('span', groupName(player.group), line, 'kp-muted');
        if (why) el('span', why + ': "' + id + '" and "' + via + '"', text, 'kp-muted');
      }
      if (!hits.length) el('span', typed ? 'No matching player.' : 'No similar names in your list. Search above or make a new player.', results, 'kp-muted');
    };
    input.oninput = () => { ui.pickQuery = input.value; draw(); };
    draw();
    const actions = el('div', undefined, card, 'kp-actions');
    button('New player from this ID', () => select('new', { nickname: isBarcode(name) ? names[0] : name, names: [...names] }), actions, 'button');
    button('Cancel', () => dialog.close(), actions, 'button ghost');
  }

  // ---------- lists and groups ----------
  function renderLists(panel) {
    const wrap = el('div', undefined, panel, 'kp-lists');
    const section = (title, help) => { const box = el('section', undefined, wrap, 'kp-card'); el('h3', title, box); el('p', help, box, 'kp-help'); return box; };

    const me = section('This is me', 'Pick the player that is you. Any of their IDs in a game is you, and the other player is the opponent.');
    const meSelect = el('select', undefined, me); meSelect.setAttribute('aria-label', 'This is me'); meSelect.add(new Option('Not set', ''));
    for (const player of [...state.players].sort(byNickname)) meSelect.add(new Option(player.nickname, player.id));
    meSelect.value = state.players.some(player => player.id === state.me) ? state.me : '';
    meSelect.onchange = () => void change('this-is-me', meSelect.value || null);

    const provided = section('Provided lists', 'Ready-made player lists with their known IDs. Removing a list keeps any player you have edited.');
    if (state.updates.pending) {
      const card = el('div', undefined, provided, 'kp-listcard update'), info = el('div', undefined, card);
      el('strong', 'Newer lists came with this version', info);
      el('span', plural(state.updates.count, 'player') + ' with current IDs. Your own edits are kept, and who you removed stays removed.', info, 'kp-muted');
      const choice = el('div', undefined, card, 'kp-choice');
      button('Skip', () => void change('decline-updates'), choice, 'button ghost');
      button('Update', async () => { if (await change('apply-updates')) toast('Provided lists updated.', 'success'); }, choice, 'button');
    }
    const grid = el('div', undefined, provided, 'kp-cards');
    for (const [id, label, blurb] of [['korean', 'Korean progamers', 'Professional and top-ladder players from Korea.'], ['foreigner', 'Foreigner players', 'Notable players from outside Korea.']]) {
      const count = state.players.filter(player => player.source === id).length;
      const card = el('div', undefined, grid, 'kp-listcard'), info = el('div', undefined, card);
      el('strong', label, info); el('span', count ? plural(count, 'player') + ' in your list' : 'Not in your list', info, 'kp-muted'); el('span', blurb, info, 'kp-muted');
      button(count ? 'Remove' : 'Add list', async () => {
        if (count && !await confirmed('Remove ' + label + '?', 'Your edits to provided players are kept.', 'Remove list')) return;
        await change(count ? 'remove-provided' : 'add-provided', id);
      }, card, count ? 'button secondary' : 'button');
    }
    const groups = section('Custom groups', 'Groups organize your list, like "Clan", "Ladder rivals" or "Friends".');
    const groupForm = el('form', undefined, groups, 'kp-inline');
    const groupInput = el('input', undefined, groupForm); groupInput.placeholder = 'New group name'; groupInput.maxLength = 80; groupInput.setAttribute('aria-label', 'New group name');
    button('Add group', () => groupForm.requestSubmit(), groupForm, 'button');
    groupForm.onsubmit = event => { event.preventDefault(); if (groupInput.value.trim()) void change('add-group', groupInput.value); };
    for (const group of state.groups) {
      const row = el('div', undefined, groups, 'kp-inline');
      const input = el('input', undefined, row); input.value = group.name; input.maxLength = 80; input.setAttribute('aria-label', 'Group name');
      el('span', plural(state.players.filter(player => player.group === group.id).length, 'player'), row, 'kp-muted');
      button('Rename', () => void change('rename-group', { id: group.id, name: input.value }), row);
      button('Delete', async () => {
        if (await confirmed('Delete this group?', 'Players in this group become ungrouped.', 'Delete')) await change('remove-group', group.id);
      }, row, 'button ghost');
    }

    if (state.repalyzer) renderRepalyzer(section);

    const backup = section('Backup', 'Export your list to keep a copy or move it to another PC. Importing replaces the current list.');
    const actions = el('div', undefined, backup, 'kp-actions');
    button('Export JSON', async () => {
      try { if (await window.buddy.knownPlayers('export')) toast('List exported.', 'success'); } catch (error) { toast(reason(error), 'error'); }
    }, actions);
    const file = el('input', undefined, actions); file.type = 'file'; file.accept = '.json,application/json'; file.hidden = true;
    button('Import JSON', () => file.click(), actions);
    file.onchange = async () => {
      const chosen = file.files?.[0];
      if (!chosen) return;
      let incoming;
      try { incoming = JSON.parse((await chosen.text()).replace(/^﻿/, '')); } catch { toast('This is not a JSON file.', 'error'); return; } finally { file.value = ''; }
      if (!await confirmed('Replace Known Players?', 'Importing replaces the current list. Export it first if you may need it.', 'Replace list')) return;
      if (await change('import', incoming)) toast('List imported: ' + plural(state.players.length, 'player') + '.', 'success');
    };
  }

  /** The list of the Repalyzer, on the same PC: taken from, added to, or kept the same. */
  function renderRepalyzer(section) {
    const { found, sync, syncedAt, error } = state.repalyzer;
    const box = section('Repalyzer', found ? 'Share this list with the Repalyzer, so a player you add in one app is known in the other.'
      : 'With the Repalyzer on this PC you can share this list with it. No player list of it was found: install it, or open it once.');
    if (!found && !sync) return;
    const label = el('label', undefined, box, 'kp-sync'), check = el('input', undefined, label);
    check.type = 'checkbox'; check.checked = sync;
    const about = el('span', undefined, label); el('strong', 'Keep both lists the same', about);
    el('span', 'Players you add, change or remove in one app follow in the other. At first nobody is removed: both lists are put together.', about, 'kp-muted');
    check.onchange = async () => {
      if (!await change('repalyzer-sync', check.checked)) render();
      else if (state.repalyzer.sync) toast('Both apps now have the same ' + plural(state.players.length, 'player') + '.', 'success');
    };
    if (sync) {
      if (error) el('p', 'Not the same right now; it is tried again by itself. (' + error + ')', box, 'kp-error');
      else if (syncedAt) el('p', 'Both lists are the same. Last change: ' + new Date(syncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + '.', box, 'kp-muted');
      return;
    }
    const actions = el('div', undefined, box, 'kp-actions');
    const exchange = (text, command, where) => button(text, async () => {
      if (!await change(command)) return;
      const { added, changed } = state.exchange;
      toast(added || changed ? plural(added, 'player') + ' added' + (changed ? ' and ' + changed.toLocaleString() + ' updated' : '') + ' ' + where + '.' : 'Nothing new: everyone was there already.', 'success');
    }, actions);
    exchange('Get players from the Repalyzer', 'repalyzer-get', 'here');
    exchange('Send players to the Repalyzer', 'repalyzer-send', 'in the Repalyzer');
    el('p', 'Either way players are only added or updated, nobody is removed. For a player in both, the later edit counts.', box, 'kp-muted');
  }

  // ---------- the window ----------
  function render() {
    if (ui.selected && ui.selected !== 'new' && !original()) { ui.selected = null; ui.draft = null; ui.base = null; }
    body.replaceChildren();
    if (state.error) el('p', 'Your saved list could not be read, so nobody is recognized. Import a copy under Lists & groups to replace it. (' + state.error + ')', body, 'kp-error');
    if (ui.adding) { renderAdding(el('div', undefined, body, 'kp-panel')); return; }
    const tabs = el('div', undefined, body, 'kp-tabs'); tabs.setAttribute('role', 'tablist');
    const defs = [['players', 'Players', state.players.length], ['lists', 'Lists & groups', state.updates.pending ? state.updates.count : 0]];
    for (const [id, label, count] of defs) {
      const tab = button(label, () => { ui.tab = id; render(); }, tabs, 'kp-tab' + (ui.tab === id ? ' active' : ''));
      tab.id = 'kpTab-' + id; tab.setAttribute('role', 'tab'); tab.setAttribute('aria-selected', String(ui.tab === id)); tab.setAttribute('aria-controls', 'kpPanel'); tab.tabIndex = ui.tab === id ? 0 : -1;
      if (count) el('span', count.toLocaleString(), tab, 'kp-count' + (id === 'lists' ? ' attention' : ''));
      tab.onkeydown = event => {
        if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
        event.preventDefault(); ui.tab = defs.find(item => item[0] !== id)[0]; render();
        document.getElementById('kpTab-' + ui.tab).focus();
      };
    }
    const panel = el('div', undefined, body, 'kp-panel'); panel.id = 'kpPanel'; panel.setAttribute('role', 'tabpanel'); panel.setAttribute('aria-labelledby', 'kpTab-' + ui.tab);
    if (ui.tab === 'lists') renderLists(panel); else renderPlayers(panel);
  }
  async function open(prepare) {
    try { state = await window.buddy.knownPlayers('read'); } catch (error) { toast(reason(error), 'error'); return false; }
    rebase(); prepare?.();
    if (!dialog.open) dialog.showModal();
    render();
    return true;
  }
  // Changed in the Repalyzer. Not redrawn while you are typing here; what you save then is added to the changed list.
  window.buddy.onPlayersChanged(() => { if (dialog.open && !document.activeElement?.matches('#knownPlayersDialog :is(input, textarea, select)')) void open(); });
  dialog.addEventListener('close', () => { ui.adding = null; ui.pickQuery = ''; });
  document.getElementById('closeKnownPlayers').onclick = () => dialog.close();
  document.getElementById('knownPlayersButton').onclick = () => void open();

  window.knownPlayers = {
    toast,
    /** Opens the window on one player. */
    edit: async id => { if (await open()) await select(id); },
    /** Opens it on an opponent's IDs, to say whose they are. The ID in the game comes first. */
    add: ids => void open(() => {
      const usable = new Map(ids.filter(id => !isBarcode(id)).map(id => [key(id), id]));
      ui.adding = { name: ids[0], names: [...usable.values()] };
    }),
    /** A game is loading: its card must not be behind this window. An unsaved player is still there when it opens again. */
    stepAside: () => { for (const opened of document.querySelectorAll('dialog[open]')) opened.close(); },
  };
})();
