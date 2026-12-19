#!/usr/bin/env bash
# Downloads the unsigned iOS IPA artifact from GitHub Actions and copies it to
# a local folder (defaults to the Windows Downloads folder on WSL).
#
# The artifact is fetched through a GitHub mirror with parallel range requests
# by default, falling back to a single stream and then to the direct signed URL.

set -euo pipefail

usage() {
  cat <<'USAGE'
用法: scripts/download-ipa.sh [选项]

选项:
  --run <id>       下载指定的 workflow run；默认取 main 上最近一次成功的 iOS unsigned IPA
  --out <目录>     输出目录；默认自动定位 Windows 的 Downloads 目录
  --mirror <前缀>  下载镜像前缀；默认 https://gh-proxy.com/，设为 direct 可禁用镜像
  --direct         不使用镜像，直接下载
  --keep-temp      保留临时文件便于排查
  -h, --help       显示帮助

环境变量:
  MIRROR           同 --mirror
  PARTS            并行分片数，默认 16

示例:
  scripts/download-ipa.sh
  scripts/download-ipa.sh --run 50456231439
  scripts/download-ipa.sh --out ~/Downloads
USAGE
}

RUN_ID=""
OUT_DIR=""
MIRROR="${MIRROR:-https://gh-proxy.com/}"
KEEP_TEMP=0
PARTS="${PARTS:-16}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --run)
      [[ $# -ge 2 ]] || { echo "--run 需要一个参数" >&2; exit 2; }
      RUN_ID="$2"
      shift 2
      ;;
    --out)
      [[ $# -ge 2 ]] || { echo "--out 需要一个参数" >&2; exit 2; }
      OUT_DIR="$2"
      shift 2
      ;;
    --mirror)
      [[ $# -ge 2 ]] || { echo "--mirror 需要一个参数" >&2; exit 2; }
      MIRROR="$2"
      shift 2
      ;;
    --direct)
      MIRROR="direct"
      shift
      ;;
    --keep-temp)
      KEEP_TEMP=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "未知参数: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

command -v gh >/dev/null 2>&1 || { echo "需要 gh CLI 并已登录 GitHub" >&2; exit 1; }
command -v curl >/dev/null 2>&1 || { echo "需要 curl" >&2; exit 1; }
command -v unzip >/dev/null 2>&1 || { echo "需要 unzip" >&2; exit 1; }

if ! gh auth status >/dev/null 2>&1; then
  echo "gh 尚未登录，请先运行 gh auth login" >&2
  exit 1
fi

REPO="$(gh repo view --json nameWithOwner --jq .nameWithOwner 2>/dev/null || true)"
if [[ -z "$REPO" ]]; then
  # Fall back to the origin remote when there is no gh repo context.
  REMOTE_URL="$(git config --get remote.origin.url 2>/dev/null || true)"
  REPO="$(printf '%s' "$REMOTE_URL" | sed -E 's#(git@github.com:|https://github.com/)##; s#\.git$##')"
fi
[[ -n "$REPO" ]] || { echo "无法确定 GitHub 仓库" >&2; exit 1; }

if [[ -z "$RUN_ID" ]]; then
  RUN_ID="$(gh run list \
    --repo "$REPO" \
    --workflow ios-unsigned.yml \
    --branch main \
    --status success \
    --limit 1 \
    --json databaseId \
    --jq '.[0].databaseId // empty')"
  [[ -n "$RUN_ID" ]] || { echo "找不到 main 上成功的 iOS unsigned IPA workflow run" >&2; exit 1; }
fi

ARTIFACT_INFO="$(gh api "repos/$REPO/actions/runs/$RUN_ID/artifacts" \
  --jq '.artifacts[] | select(.name == "quire-nsh-unsigned-ipa" and (.expired | not)) | "\(.id) \(.size_in_bytes)"' | head -n 1)"
if [[ -z "$ARTIFACT_INFO" ]]; then
  echo "run $RUN_ID 没有可用的 quire-nsh-unsigned-ipa 产物（可能已过期或尚未生成）" >&2
  exit 1
fi
read -r ARTIFACT_ID SIZE_BYTES <<<"$ARTIFACT_INFO"
[[ "$SIZE_BYTES" =~ ^[0-9]+$ && "$SIZE_BYTES" -gt 0 ]] || { echo "无法读取产物大小" >&2; exit 1; }

if [[ -z "$OUT_DIR" ]]; then
  WIN_USER="${WIN_USER:-}"
  if command -v cmd.exe >/dev/null 2>&1; then
    WIN_USER="$(cmd.exe /c 'echo %USERNAME%' 2>/dev/null | tr -d '\r' || true)"
  fi
  if [[ -n "$WIN_USER" && -d "/mnt/c/Users/$WIN_USER/Downloads" ]]; then
    OUT_DIR="/mnt/c/Users/$WIN_USER/Downloads"
  elif [[ -d /mnt/c/Users ]]; then
    OUT_DIR="$(find /mnt/c/Users -maxdepth 2 -type d -name Downloads 2>/dev/null | head -n 1 || true)"
  fi
  [[ -n "$OUT_DIR" ]] || OUT_DIR="$HOME/Downloads"
fi
mkdir -p "$OUT_DIR"

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/quire-ipa.XXXXXX")"
cleanup() {
  if [[ "$KEEP_TEMP" == "1" ]]; then
    echo "临时文件保留在 $TMP_DIR"
  else
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT

HEADERS="$TMP_DIR/headers.txt"
BODY="$TMP_DIR/body.txt"
URL=""
TOKEN="$(gh auth token)"
echo "仓库: $REPO  run: $RUN_ID  artifact: $ARTIFACT_ID（$((SIZE_BYTES / 1024 / 1024)) MB）"
echo "解析下载地址…"
curl -sS -D "$HEADERS" -o "$BODY" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Accept: application/vnd.github+json" \
  "https://api.github.com/repos/$REPO/actions/artifacts/$ARTIFACT_ID/zip"
URL="$(awk 'BEGIN { IGNORECASE=1 } /^location:/ { sub(/^location:[[:space:]]*/, ""); sub(/\r$/, ""); print; exit }' "$HEADERS")"
if [[ -z "$URL" ]]; then
  echo "GitHub API 没有返回下载地址：" >&2
  head -c 500 "$BODY" >&2 || true
  echo >&2
  exit 1
fi

if [[ "$MIRROR" == "direct" ]]; then
  PREFIX=""
else
  [[ "$MIRROR" == */ ]] || MIRROR="$MIRROR/"
  PREFIX="$MIRROR"
fi

ZIP="$TMP_DIR/artifact.zip"

validate_zip() {
  unzip -tq "$ZIP" >/dev/null 2>&1
}

download_serially() {
  local prefix="$1"
  local label="$2"
  echo "使用 $label 下载…"
  curl -fSL --retry 2 --retry-delay 1 --connect-timeout 10 --max-time 300 \
    -o "$ZIP" "${prefix}${URL}"
}

download_parallel() {
  local prefix="$1"
  local parts="$PARTS"
  (( parts > 0 )) || parts=1
  (( parts <= 32 )) || parts=32
  local chunk=$(( (SIZE_BYTES + parts - 1) / parts ))
  local actual_parts=$(( (SIZE_BYTES + chunk - 1) / chunk ))
  local parts_dir="$TMP_DIR/parts"
  rm -rf "$parts_dir"
  mkdir -p "$parts_dir"

  echo "通过镜像并行下载（${actual_parts} 个分片）…"
  export URL PREFIX="$prefix" SIZE_BYTES CHUNK="$chunk" PARTS_DIR="$parts_dir"
  if ! seq 0 $((actual_parts - 1)) | xargs -P "$actual_parts" -I{} bash -c '
    i={}
    start=$((i * CHUNK))
    end=$((start + CHUNK - 1))
    if (( end >= SIZE_BYTES )); then end=$((SIZE_BYTES - 1)); fi
    expected=$((end - start + 1))
    file="$PARTS_DIR/part.$(printf "%03d" "$i")"
    curl -fsSL --retry 2 --retry-delay 1 --connect-timeout 10 --max-time 180 \
      -r "$start-$end" -o "$file" "${PREFIX}${URL}" || exit 1
    actual=$(wc -c < "$file" | tr -d " ")
    [[ "$actual" == "$expected" ]] || exit 1
  '; then
    return 1
  fi

  cat "$parts_dir"/part.* > "$ZIP"
  [[ "$(wc -c < "$ZIP" | tr -d ' ')" == "$SIZE_BYTES" ]]
}

downloaded=0
if [[ -n "$PREFIX" ]]; then
  if download_parallel "$PREFIX" && validate_zip; then
    downloaded=1
  else
    echo "镜像并行下载不完整，尝试单流镜像下载…" >&2
    rm -f "$ZIP"
    if download_serially "$PREFIX" "镜像 $MIRROR" && validate_zip; then
      downloaded=1
    fi
  fi
fi

if [[ "$downloaded" != "1" ]]; then
  rm -f "$ZIP"
  if download_serially "" "GitHub 直连" && validate_zip; then
    downloaded=1
  fi
fi

if [[ "$downloaded" != "1" ]]; then
  echo "下载失败：产物校验未通过" >&2
  exit 1
fi

IPA_NAME="$(unzip -Z1 "$ZIP" | grep -E '\.ipa$' | head -n 1 || true)"
if [[ -z "$IPA_NAME" ]]; then
  echo "产物中没有 .ipa 文件" >&2
  exit 1
fi
unzip -j -o "$ZIP" "$IPA_NAME" -d "$TMP_DIR/extract" >/dev/null
IPA_PATH="$TMP_DIR/extract/$(basename "$IPA_NAME")"
DEST="$OUT_DIR/$(basename "$IPA_NAME")"
cp "$IPA_PATH" "$DEST"
echo "已保存: $DEST（$(du -h "$DEST" | cut -f1)）"
