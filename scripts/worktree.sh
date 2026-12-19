#!/usr/bin/env bash
# Creates an isolated git worktree next to this repository and pre-seeds the
# ignored build caches (.nsh/ and target/) so nsh does not rebuild the Rust
# test runner and dependencies from scratch.

set -euo pipefail

usage() {
  cat <<'USAGE'
用法: scripts/worktree.sh <branch> [worktree-name]

在当前仓库同级创建 worktree：
  路径    <仓库目录名>-<worktree-name>（默认 name 为把 branch 的 / 换成 -）
  分支    <branch>；不存在则从当前 HEAD 创建，已存在且未被占用则直接检出
  缓存    复制 .nsh/ 并改写其中的仓库绝对路径；用硬链接克隆 target/

示例:
  scripts/worktree.sh feat/fulltext-search
  scripts/worktree.sh feat/foo my-foo

清理:
  git worktree remove <路径>
  git branch -d <branch>
USAGE
}

if [[ $# -lt 1 || $# -gt 2 || "$1" == "-h" || "$1" == "--help" ]]; then
  usage
  exit 0
fi

branch="$1"
repo_root="$(git rev-parse --show-toplevel)"
repo_name="$(basename "$repo_root")"
safe_branch="${branch//\//-}"
name="${2:-$safe_branch}"
dest="$(dirname "$repo_root")/${repo_name}-${name}"

if [[ -e "$dest" ]]; then
  echo "错误：目标路径已存在：$dest" >&2
  exit 1
fi

if git show-ref --verify --quiet "refs/heads/$branch"; then
  if git worktree list --porcelain | grep -qx "branch refs/heads/$branch"; then
    echo "错误：分支 $branch 已经被另一个 worktree 检出了" >&2
    exit 1
  fi
  git worktree add "$dest" "$branch"
else
  git worktree add -b "$branch" "$dest" HEAD
fi

commit="$(git -C "$dest" rev-parse --short HEAD)"
echo "已创建 worktree：$dest"
echo "分支：$branch（基于当前 HEAD $commit，未提交改动不会带入）"

if [[ -d "$repo_root/.nsh" ]]; then
  echo "复制 .nsh/ 生成文件…"
  cp -a "$repo_root/.nsh" "$dest/.nsh"
  if command -v perl >/dev/null 2>&1; then
    find "$dest/.nsh" -type f -print0 | while IFS= read -r -d '' file; do
      if grep -Iq . "$file" 2>/dev/null && grep -qF -- "$repo_root" "$file" 2>/dev/null; then
        OLD="$repo_root" NEW="$dest" perl -pi -e 's/\Q$ENV{OLD}\E/$ENV{NEW}/g' "$file"
      fi
    done
  else
    echo "提示：未找到 perl，.nsh/ 中指向旧仓库的绝对路径不会被改写，nsh 会按需重新生成。" >&2
  fi
fi

if [[ -d "$repo_root/target" && ! -e "$dest/target" ]]; then
  echo "复用 target/ 编译缓存（硬链接克隆）…"
  if ! cp -al "$repo_root/target" "$dest/target" 2>/dev/null; then
    rm -rf "$dest/target"
    ln -s "$repo_root/target" "$dest/target"
    echo "硬链接克隆失败，改为符号链接共享 target/（不要同时在两个 worktree 里跑构建）。"
  fi
fi

echo "完成。进入并运行："
echo "  cd \"$dest\""
echo "  nsh check"
echo "  nsh test"
