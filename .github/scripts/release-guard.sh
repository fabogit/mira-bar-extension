#!/usr/bin/env bash
# Decides whether a release run publishes, and refuses a tag that must not be published.
#
# A branch ref builds only (publish=false). A tag ref publishes (publish=true, tag=<tag>) only if:
#   - the tag is vX.Y.Z (digits only: no pre-release or build suffix),
#   - it equals "v" + the version in package.json,
#   - the tagged commit is on main (an ancestor of main, or main itself),
#   - no GitHub release exists for it yet: a published release and its tag are never replaced.
# Every value comes from the environment, never from template expansion in the workflow.
#
# Env: REF_TYPE, REF_NAME (github.ref_type, github.ref_name), SHA (the commit built), REPO (owner/name),
#      GH_TOKEN (read access to the repository). Run from the repository root (reads package.json).
# Outputs go to $GITHUB_OUTPUT (stdout when unset, for local runs).
set -euo pipefail

: "${REF_TYPE:?}" "${REF_NAME:?}" "${SHA:?}" "${REPO:?}"
out="${GITHUB_OUTPUT:-/dev/stdout}"

fail() {
  echo "::error::$*" >&2
  exit 1
}

if [ "$REF_TYPE" != tag ]; then
  echo "::notice::$REF_TYPE $REF_NAME is not a tag: build only, nothing is published"
  echo "publish=false" >> "$out"
  exit 0
fi

tag="$REF_NAME"
if ! [[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  # printf %q: the name is shown escaped, never interpreted.
  fail "tag $(printf '%q' "$tag") is not vX.Y.Z"
fi

version="$(jq -r .version package.json)"
if [ "$tag" != "v$version" ]; then
  fail "tag $tag does not match package.json version $version"
fi

# base...head: "identical" or "behind" when the tagged commit is main or one of its ancestors.
status="$(gh api "repos/$REPO/compare/main...$SHA" --jq .status)" || fail "could not compare $SHA with main"
case "$status" in
  identical | behind) ;;
  *) fail "tagged commit $SHA is not on main (compare: $status)" ;;
esac

# A published release for this tag: refuse (re-run of a finished release, or a moved tag).
# Only "HTTP 404" means there is none; any other error fails the run.
err="$(mktemp)"
trap 'rm -f "$err"' EXIT
if url="$(gh api "repos/$REPO/releases/tags/$tag" --jq .html_url 2> "$err")"; then
  fail "a release for $tag already exists ($url): published releases are never replaced, release a new patch version"
elif ! grep -q 'HTTP 404' "$err"; then
  cat "$err" >&2
  fail "could not check whether a release for $tag exists"
fi

echo "Publishing $tag ($SHA, on main, no release yet)"
{
  echo "publish=true"
  echo "tag=$tag"
} >> "$out"
