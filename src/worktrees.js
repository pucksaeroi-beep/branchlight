// Worktrees: several checkouts of one repository, each in its own folder (git worktree).
import { h, icon, popupMenu, modal, confirm, toast } from './ui/h.js';
import { app, op, render, showError } from './app.js';

const R = () => app.active;
const short = (sha) => (sha || '').slice(0, 7);
const base = (p) => p.replace(/\/+$/, '').split('/').pop();
const dir = (p) => p.replace(/\/+$/, '').replace(/\/[^/]*$/, '') || '/';
const tilde = (p) => (app.home && p.startsWith(app.home + '/') ? '~' + p.slice(app.home.length) : p);
const slug = (s) => s.trim().replace(/[/\\]+/g, '-').replace(/[^\w.@+-]+/g, '-').replace(/^[-.]+|-+$/g, '') || 'worktree';
const cleanName = (s) => s.trim().replace(/\s+/g, '-').replace(/\.\.+/g, '.').replace(/^[-.]+/, '').replace(/[~^:?*[\\\x00-\x20]/g, '');

/** Display name: the folder, or "main" for the main checkout when it has the repository's name. */
export const wtName = (w) => base(w.path);
export const slugOf = (b) => slug(b);
export const wtLabel = (w) => (w.detached ? `detached at ${short(w.head)}` : w.bare ? 'bare' : w.branch || '—');

function mainPath(repo = R()) { return repo.worktrees[0]?.path || repo.path; }
function tabFor(p) { return app.tabs.find((t) => t.path === p); }

async function reloadAll() {
  await Promise.all(app.tabs.map((t) => t.load()));
  render();
}

// ---------------------------------------------------------------- open

/** Open (or switch to) the tab for a worktree. */
export async function open(w) {
  if (w.missing) return toast(`${tilde(w.path)} no longer exists — prune it from the Worktrees menu`, 'error');
  if (w.bare) return toast('A bare repository has no working tree to open', 'error');
  await app.views.openFolder(w.path);
}

// ---------------------------------------------------------------- create

/**
 * New worktree dialog.
 *   mode: 'new' (new branch), 'existing' (a local or remote branch), 'detached' (a commit)
 *   at:   commit / ref to start from; branch: preselected branch for 'existing'
 */
export async function create({ mode = 'new', at = null, branch = null } = {}) {
  const repo = R();
  if (!repo?.snap) return;
  if (!repo.snap.head) return toast('Make a first commit before adding worktrees', 'error');
  const { refs } = repo.snap;
  const busy = new Set(repo.worktrees.map((w) => w.branch).filter(Boolean));
  const locals = new Set(refs.local.map((b) => b.name));

  // starting points for a new branch / detached worktree
  const starts = [];
  if (at && !refs.local.some((b) => b.name === at) && !refs.remote.some((r) => r.name === at)) {
    const c = repo.snap.commits.find((x) => x.sha === at);
    starts.push([at, `${short(at)}  ${c ? c.subject.slice(0, 50) : ''}`]);
  }
  starts.push(['HEAD', `HEAD (${repo.branch || short(repo.snap.head)})`]);
  for (const b of refs.local) starts.push([b.name, b.name]);
  for (const r of refs.remote) starts.push([r.name, r.name]);
  for (const t of refs.tags) starts.push([t.name, 'tag ' + t.name]);
  const startSel = h('select', { class: 'input mono' }, starts.map(([v, l]) => h('option', { value: v, selected: v === (at || 'HEAD') }, l)));

  // branches that can be checked out: local ones not in use + remote ones without a local twin
  const avail = [
    ...refs.local.filter((b) => !busy.has(b.name)).map((b) => ({ v: 'l:' + b.name, l: b.name })),
    ...refs.remote.filter((r) => !locals.has(r.branch)).map((r) => ({ v: 'r:' + r.name, l: r.name + '  (new local ' + r.branch + ')' })),
  ];
  const pre = branch ? (locals.has(branch) ? 'l:' + branch : 'r:' + branch) : null;
  const branchSel = h('select', { class: 'input mono' }, avail.length
    ? avail.map((o) => h('option', { value: o.v, selected: o.v === pre }, o.l))
    : h('option', { value: '' }, 'Every branch is already checked out'));

  const nameIn = h('input', { class: 'input mono', placeholder: 'feature/my-branch', spellcheck: 'false' });
  const parent = { v: `${dir(mainPath(repo))}/${base(mainPath(repo))}.worktrees` };
  const parentBtn = h('button', { class: 'btn dir-btn wt-dir', title: 'Choose the parent folder' }, tilde(parent.v));
  parentBtn.addEventListener('click', async () => {
    const p = await window.bl.repo.pickDir('Create the worktree inside…', dir(mainPath(repo)));
    if (p) { parent.v = p; parentBtn.textContent = tilde(p); preview(); }
  });
  const folderIn = h('input', { class: 'input mono', spellcheck: 'false' });
  let folderEdited = false;
  folderIn.addEventListener('input', () => { folderEdited = true; preview(); });
  const openTab = h('input', { type: 'checkbox', checked: true });
  const hint = h('div', { class: 'hint' });
  const pathLine = h('div', { class: 'muted small mono wt-path' });

  let cur = avail.length || mode !== 'existing' ? mode : 'new';
  // built on each switch: the start-point <select> is shared by two modes
  const rows = {
    new: () => [h('label', { class: 'field' }, 'New branch name', nameIn), h('label', { class: 'field' }, 'Start from', startSel)],
    existing: () => [h('label', { class: 'field' }, 'Branch', branchSel)],
    detached: () => [h('label', { class: 'field' }, 'Commit, branch or tag', startSel)],
  };
  const fields = h('div', {});
  const segBtns = [['new', 'New branch'], ['existing', 'Existing branch'], ['detached', 'Detached']].map(([k, l]) => {
    const b = h('button', { class: 'seg-btn', type: 'button' }, l);
    b.addEventListener('click', () => { cur = k; drawMode(); });
    return [k, b];
  });
  const seg = h('div', { class: 'seg wide wt-seg' }, segBtns.map(([, b]) => b));

  function chosen() {
    if (cur === 'new') return { branch: cleanName(nameIn.value), base: startSel.value };
    if (cur === 'detached') return { base: startSel.value };
    const v = branchSel.value;
    if (!v) return {};
    return v.startsWith('l:') ? { branch: v.slice(2) } : { remote: v.slice(2), branch: v.slice(2).replace(/^[^/]+\//, '') };
  }
  function suggested() {
    const c = chosen();
    if (c.branch) return slug(c.branch);
    if (cur === 'detached') return slug(c.base === 'HEAD' ? `detached-${short(repo.snap.head)}` : c.base.length === 40 ? 'detached-' + short(c.base) : c.base);
    return '';
  }
  function preview() {
    if (!folderEdited) folderIn.value = suggested();
    const c = chosen();
    const full = `${parent.v}/${folderIn.value.trim()}`;
    pathLine.textContent = folderIn.value.trim() ? tilde(full) : '';
    hint.textContent = cur === 'new' && c.branch && locals.has(c.branch) ? 'A branch with this name already exists'
      : cur === 'new' && c.branch && c.branch !== nameIn.value.trim() ? `Will be created as “${c.branch}”`
        : repo.worktrees.some((w) => w.path === full) ? 'A worktree already uses this folder' : '';
  }
  function drawMode() {
    for (const [k, b] of segBtns) b.classList.toggle('on', k === cur);
    fields.replaceChildren(...rows[cur]());
    preview();
    (cur === 'new' ? nameIn : cur === 'existing' ? branchSel : startSel).focus();
  }
  nameIn.addEventListener('input', preview);
  startSel.addEventListener('change', preview);
  branchSel.addEventListener('change', preview);

  const body = [
    h('p', { class: 'muted small wt-intro' }, 'A worktree is another folder with its own checkout of this repository. Work on two branches at once without stashing.'),
    seg, fields,
    h('label', { class: 'field' }, 'Location', parentBtn),
    h('label', { class: 'field' }, 'Folder name', folderIn),
    pathLine, hint,
    h('label', { class: 'check' }, openTab, 'Open the worktree in a new tab'),
  ];
  setTimeout(drawMode);
  const r = await modal('New worktree', body, [{ label: 'Cancel' }, {
    label: 'Create Worktree', primary: true, onClick: (close) => {
      const c = chosen();
      const folder = folderIn.value.trim();
      if (!folder || folder.includes('/') || folder === '.' || folder === '..') { hint.textContent = 'Enter a folder name'; return; }
      if (cur === 'new' && !c.branch) { hint.textContent = 'Enter a branch name'; nameIn.focus(); return; }
      if (cur === 'new' && locals.has(c.branch)) { hint.textContent = 'A branch with this name already exists'; return; }
      if (cur === 'existing' && !c.branch) return;
      close({ ...c, dir: `${parent.v}/${folder}`, open: openTab.checked });
    },
  }], { class: 'wide' });
  if (!r) return;

  const args = cur === 'new' ? { mode: 'new', branch: r.branch, base: r.base }
    : cur === 'detached' ? { mode: 'detached', base: r.base }
      : r.remote ? { mode: 'track', branch: r.branch, base: r.remote } : { mode: 'existing', branch: r.branch };
  repo.busy++; app.views.renderToolbar?.();
  let made = null;
  try { made = await window.bl.git.op(repo.path, 'worktreeAdd', { dir: r.dir, ...args }); } catch (e) { showError(e.message, 'worktree add', repo); } finally { repo.busy--; }
  await reloadAll();
  if (!made) return;
  toast(`Worktree created at ${tilde(made)}`);
  if (r.open) await app.views.openFolder(made);
}

// ---------------------------------------------------------------- remove / move / lock

export async function remove(w) {
  const repo = R();
  if (w.main) return toast('The main worktree can’t be removed', 'error');
  if (w.missing) return prune();
  if (w.locked) return toast(`${wtName(w)} is locked${w.lockReason ? ` (${w.lockReason})` : ''} — unlock it first`, 'error');
  const delBranch = w.branch ? h('input', { type: 'checkbox' }) : null;
  const force = h('input', { type: 'checkbox', checked: false });
  const body = [
    h('p', {}, `The folder ${tilde(w.path)} is deleted. Commits stay in the repository.`),
    w.changes ? h('p', { class: 'wt-warn' }, icon('alert'), `${w.changes} uncommitted file(s) in this worktree will be lost.`) : null,
    w.changes ? h('label', { class: 'check' }, force, 'Delete anyway, with the uncommitted changes') : null,
    delBranch ? h('label', { class: 'check' }, delBranch, `Also delete the branch ${w.branch}`) : null,
  ];
  const ok = await modal(`Remove worktree ${wtName(w)}?`, body, [{ label: 'Cancel' }, { label: 'Remove', primary: true, danger: true, onClick: (c) => {
    if (w.changes && !force.checked) { force.parentElement.classList.add('shake'); setTimeout(() => force.parentElement.classList.remove('shake'), 400); return; }
    c(true);
  } }]);
  if (!ok) return;
  const own = tabFor(w.path);
  const main = mainPath(repo);
  let done = false;
  const run = async (f) => { await window.bl.git.op(repo.path, 'worktreeRemove', w.path, f); done = true; };
  try { await run(!!force.checked); } catch (e) {
    const dirty = /modified or untracked|is dirty|contains modified/i.test(e.message);
    if (!dirty) showError(e.message, 'worktree remove', repo);
    else if (await confirm('Worktree has changes', 'Git found uncommitted or untracked files. Delete them together with the worktree?', 'Delete Anyway', true)) {
      try { await run(true); } catch (e2) { showError(e2.message, 'worktree remove', repo); }
    }
  }
  // the tab of a removed worktree goes away; when it was the one in front, show the main checkout
  if (done && own) {
    if (own === app.active) await app.views.openFolder(main);
    app.views.closeTab(own, { forget: true });
  }
  if (done && delBranch?.checked) {
    const target = tabFor(main) || app.tabs.find((t) => t.path !== w.path);
    if (target && !(await op('deleteBranch', [w.branch, false], { quiet: true, reload: false, repo: target }))
      && await confirm(`${w.branch} is not fully merged`, 'Delete it anyway? Commits only on this branch may be lost.', 'Force Delete', true)) {
      await op('deleteBranch', [w.branch, true], { reload: false, repo: target });
    }
  }
  await reloadAll();
  if (done) toast(`Removed worktree ${wtName(w)}`);
}

export async function move(w) {
  const repo = R();
  if (w.main) return toast('The main worktree can’t be moved', 'error');
  if (w.locked) return toast(`${wtName(w)} is locked — unlock it first`, 'error');
  const parent = { v: dir(w.path) };
  const parentBtn = h('button', { class: 'btn dir-btn wt-dir' }, tilde(parent.v));
  parentBtn.addEventListener('click', async () => { const p = await window.bl.repo.pickDir('Move the worktree into…', parent.v); if (p) { parent.v = p; parentBtn.textContent = tilde(p); } });
  const name = h('input', { class: 'input mono', value: wtName(w), spellcheck: 'false' });
  const r = await modal(`Move worktree ${wtName(w)}`, [h('label', { class: 'field' }, 'Location', parentBtn), h('label', { class: 'field' }, 'Folder name', name)],
    [{ label: 'Cancel' }, { label: 'Move', primary: true, onClick: (c) => { const n = name.value.trim(); if (n && !n.includes('/')) c(`${parent.v}/${n}`); } }]);
  if (!r || r === w.path) return;
  const own = tabFor(w.path);
  try {
    const to = await window.bl.git.op(repo.path, 'worktreeMove', w.path, r);
    if (own) { await app.views.openFolder(to); app.views.closeTab(own, { forget: true }); }
    toast(`Moved to ${tilde(to)}`);
  } catch (e) { showError(e.message, 'worktree move', repo); }
  await reloadAll();
}

export async function lock(w) {
  const reason = h('input', { class: 'input', placeholder: 'Reason (optional), e.g. “on the external drive”' });
  const r = await modal(`Lock ${wtName(w)}?`, [h('p', { class: 'muted' }, 'A locked worktree is never pruned, moved or removed by git until you unlock it.'), reason],
    [{ label: 'Cancel' }, { label: 'Lock', primary: true, onClick: (c) => c({ reason: reason.value.trim() }) }]);
  if (r) await op('worktreeLock', [w.path, r.reason], { ok: `Locked ${wtName(w)}` }).then(reloadAll);
}

export const unlock = (w) => op('worktreeUnlock', [w.path], { ok: `Unlocked ${wtName(w)}` }).then(reloadAll);

export async function prune() {
  const gone = R().worktrees.filter((w) => w.prunable && !w.locked);
  const msg = gone.length
    ? `Forget ${gone.length} worktree(s) whose folder no longer exists:\n${gone.map((w) => '• ' + tilde(w.path)).join('\n')}`
    : 'Git will forget worktrees whose folders were deleted. Nothing is listed as missing right now.';
  if (await confirm('Prune worktrees?', h('p', { class: 'pre-line' }, msg), 'Prune')) {
    await op('worktreePrune', [], { ok: gone.length ? `Pruned ${gone.length} worktree(s)` : 'Nothing to prune' });
    await reloadAll();
  }
}

// ---------------------------------------------------------------- menus

const copy = (t) => window.bl.shell.copy(t).then(() => toast('Path copied'));
const shellIn = (w, how) => window.bl.shell.worktree(R().path, w.path, how).catch((e) => toast(e.message, 'error'));

export function menu(w, e) {
  popupMenu([
    { header: wtName(w) + (w.main ? ' · main' : '') },
    { label: w.current ? 'This tab' : tabFor(w.path) ? 'Switch to Tab' : 'Open in New Tab', icon: 'worktree', disabled: w.current || w.missing || w.bare, onClick: () => open(w) },
    w.branch && !w.current ? { label: `Select ${w.branch} in Graph`, icon: 'branch', onClick: () => app.views.selectSha(w.head) } : null,
    '-',
    { label: 'Open in Finder', icon: 'folder', disabled: w.missing, onClick: () => shellIn(w, 'finder') },
    { label: 'Open in Terminal', icon: 'terminal', disabled: w.missing, onClick: () => shellIn(w, 'terminal') },
    { label: 'Open in VS Code', icon: 'code', disabled: w.missing, onClick: () => shellIn(w, 'editor') },
    { label: 'Copy Path', icon: 'copy', onClick: () => copy(w.path) },
    '-',
    w.locked ? { label: 'Unlock', icon: 'unlock', onClick: () => unlock(w) } : { label: 'Lock…', icon: 'lock', disabled: w.main, onClick: () => lock(w) },
    { label: 'Move…', icon: 'move', disabled: w.main || w.locked || w.missing, onClick: () => move(w) },
    w.missing ? { label: 'Prune Missing Worktrees…', icon: 'trash', onClick: prune }
      : { label: 'Remove Worktree…', icon: 'trash', danger: true, disabled: w.main || w.locked, onClick: () => remove(w) },
  ], e);
}

export function sectionMenu(e) {
  popupMenu([
    { label: 'New Worktree…', icon: 'plus', onClick: () => create() },
    { label: 'New Worktree for Existing Branch…', icon: 'branch', onClick: () => create({ mode: 'existing' }) },
    '-',
    { label: 'Prune Missing Worktrees…', icon: 'trash', onClick: prune },
  ], e);
}

/** Toolbar crumb menu: jump between the worktrees of this repository. */
export function switchMenu(anchor) {
  const repo = R();
  popupMenu([
    { header: 'Worktrees' },
    ...repo.worktrees.map((w) => ({
      label: `${wtName(w)} — ${wtLabel(w)}`, icon: w.main ? 'repo' : 'worktree', checked: w.current, disabled: w.missing || w.bare,
      onClick: () => (w.current ? null : open(w)),
    })),
    '-',
    { label: 'New Worktree…', icon: 'plus', onClick: () => create() },
  ], anchor);
}

/** Checking out a branch that lives in another worktree: offer to open that worktree instead. */
export async function busyBranch(name, w) {
  const r = await modal(`${name} is checked out in another worktree`, h('p', {}, `Git allows a branch in one worktree at a time. ${name} is in ${tilde(w.path)}.`),
    [{ label: 'Cancel' }, { label: 'Open That Worktree', primary: true, value: true }]);
  if (r) await open(w);
}
