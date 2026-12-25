#!/usr/bin/env bash
# Build, sign, and run voxl on macOS so Screen Recording / Accessibility (TCC)
# grants survive rebuilds. Plain `cargo build` output is ad-hoc signed, and
# TCC keys ad-hoc binaries by cdhash, which changes on every relink; signing
# with a stable identifier + certificate (see scripts/macos-signing-cert.sh)
# keeps the designated requirement identical.
#
# Usage: scripts/macos-dev.sh [voxl args...]
#   VOXL_BUILD_ONLY=1          build and sign only, do not run
#   VOXL_CARGO_ARGS="--locked" extra args for cargo build
#   VOXL_CODESIGN_IDENTITY     signing identity (default "Voxl Local Code Signing";
#                              a Developer ID identity works too)
#   VOXL_SIGNING_KEYCHAIN      dedicated keychain (default ~/.config/voxl/signing.keychain-db)
#   VOXL_KEYCHAIN_PASSWORD     that keychain's password (default: the password
#                              file scripts/macos-signing-cert.sh wrote,
#                              ~/.config/voxl/signing-keychain-password;
#                              VOXL_SIGNING_PASSWORD_FILE overrides its path)
#
# Never change BUNDLE_ID or the certificate once granted: TCC is keyed to
# both, and changing either asks for permission again (once).
set -euo pipefail

cd "$(dirname "$0")/.."

BUNDLE_ID=io.github.tembo.voxl
IDENTITY=${VOXL_CODESIGN_IDENTITY:-Voxl Local Code Signing}
KC=${VOXL_SIGNING_KEYCHAIN:-$HOME/.config/voxl/signing.keychain-db}
PW_FILE=${VOXL_SIGNING_PASSWORD_FILE:-$HOME/.config/voxl/signing-keychain-password}
KC_PASSWORD=${VOXL_KEYCHAIN_PASSWORD:-}
if [[ -z $KC_PASSWORD && -r $PW_FILE ]]; then
	KC_PASSWORD=$(cat "$PW_FILE")
fi
BIN=target/release/voxl

# shellcheck disable=SC2086 # VOXL_CARGO_ARGS is meant to split into words
cargo build --release ${VOXL_CARGO_ARGS:-}

sign() {
	local hash=""
	if [[ -f $KC ]]; then
		security unlock-keychain -p "$KC_PASSWORD" "$KC" 2>/dev/null || true
		hash=$(security find-identity -p codesigning "$KC" 2>/dev/null |
			grep -F "\"$IDENTITY\"" | grep -oE '[A-F0-9]{40}' | head -n 1 || true)
	fi
	if [[ -z $hash ]]; then
		# Developer ID and other identities live in the login keychain.
		hash=$(security find-identity -p codesigning 2>/dev/null |
			grep -F "\"$IDENTITY\"" | grep -oE '[A-F0-9]{40}' | head -n 1 || true)
	fi
	if [[ -z $hash ]]; then
		echo "warning: signing identity \"$IDENTITY\" not found; leaving the ad-hoc" >&2
		echo "binary as-is, so TCC grants will reset on the next relink." >&2
		echo "Run scripts/macos-signing-cert.sh once to create it." >&2
		return 0
	fi
	codesign --force --sign "$hash" --identifier "$BUNDLE_ID" \
		--timestamp=none "$BIN"
	echo "signed $BIN as $BUNDLE_ID with \"$IDENTITY\""
}

sign

if [[ ${VOXL_BUILD_ONLY:-} == 1 ]]; then
	exit 0
fi
exec "./$BIN" "$@"
