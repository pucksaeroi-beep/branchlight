const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const G = require('../electron/git.cjs');

test('parseWorktrees reads branch, detached, bare, locked and prunable entries', () => {
  const out = [
    'worktree /src/app', 'HEAD aaaa', 'branch refs/heads/main', '',
    'worktree /src/app.worktrees/feature-x', 'HEAD bbbb', 'branch refs/heads/feature/x', 'locked on the usb drive', '',
    'worktree /src/app.worktrees/old', 'HEAD cccc', 'detached', 'prunable gitdir file points to non-existent location', '',
    'worktree /src/bare.git', 'bare', '', ''].join('\n');
  const w = G.parseWorktrees(out);
  assert.equal(w.length, 4);
  assert.deepEqual([w[0].main, w[0].branch, w[0].head], [true, 'main', 'aaaa']);
  assert.deepEqual([w[1].main, w[1].branch, w[1].locked, w[1].lockReason], [false, 'feature/x', true, 'on the usb drive']);
  assert.deepEqual([w[2].detached, w[2].branch, w[2].prunable], [true, null, true]);
  assert.equal(w[3].bare, true);
});

test('parseWorktrees: locked without a reason', () => {
  const w = G.parseWorktrees('worktree /a\nHEAD 1\nbranch refs/heads/x\nlocked\n');
  assert.deepEqual([w[0].locked, w[0].lockReason], [true, '']);
});

test('safeDir only accepts absolute folders without ..', () => {
  assert.equal(G.safeDir('/Users/me/app.worktrees/x'), '/Users/me/app.worktrees/x');
  for (const bad of ['', 'relative/x', '--force', '/a/../b', '/a\nb']) assert.throws(() => G.safeDir(bad));
});

test('worktrees() lists checkouts with current, changes and missing folders', async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bl-wt-')));
  const repo = path.join(tmp, 'repo');
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' } });
  try {
    fs.mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
    git(repo, 'branch', 'feat');
    git(repo, 'worktree', 'add', '-q', '-b', 'new one'.replace(' ', '-'), path.join(tmp, 'deep', 'w 1'), 'HEAD');
    git(repo, 'worktree', 'add', '-q', path.join(tmp, 'w2'), 'feat');
    git(repo, 'worktree', 'add', '-q', '--detach', path.join(tmp, 'w3'), 'HEAD');
    fs.writeFileSync(path.join(tmp, 'deep', 'w 1', 'a.txt'), 'x');
    fs.rmSync(path.join(tmp, 'w3'), { recursive: true });

    const list = await G.worktrees(path.join(tmp, 'deep', 'w 1'));
    assert.deepEqual(list.map((w) => path.basename(w.path)), ['repo', 'w 1', 'w2', 'w3']);
    const [main, w1, w2, w3] = list;
    assert.equal(main.main, true);
    assert.deepEqual([w1.current, w1.branch, w1.changes], [true, 'new-one', 1]);
    assert.deepEqual([w2.current, w2.branch, w2.changes], [false, 'feat', 0]);
    assert.deepEqual([w3.detached, w3.missing, w3.prunable], [true, true, true]);

    const found = await G.findWorktree(repo, path.join(tmp, 'w2'));
    assert.equal(found.branch, 'feat');
    await assert.rejects(() => G.findWorktree(repo, tmp), /Not a worktree/);
    assert.equal(G.gitDir(path.join(tmp, 'w2')), path.join(repo, '.git', 'worktrees', 'w2'));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
