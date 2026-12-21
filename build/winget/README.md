# winget

`manifests/` is the first ABS2Kindle submission to the [Windows Package Manager repository](https://github.com/microsoft/winget-pkgs), as `TheSingularis.ABS2Kindle`. Once winget accepts it, the copy in `microsoft/winget-pkgs` is the one that counts, and `release.yml` updates it from there.

## Submit the first version

1. Create a GitHub [classic token](https://github.com/settings/tokens/new?scopes=public_repo&description=winget) with only the `public_repo` scope. Fine-grained tokens don't work with Microsoft's tool.
2. Save it as a [repository secret](https://github.com/TheSingularis/ABS2Kindle/settings/secrets/actions/new) named `WINGET_TOKEN`.
3. Open the [winget workflow](https://github.com/TheSingularis/ABS2Kindle/actions/workflows/winget.yml), select **Run workflow**, tick the submit box, and run it. It tests the manifests, then opens the pull request from your account.
4. Open the pull request and follow the Microsoft bot's instructions to accept the contributor licence agreement.

Microsoft's checks run on the pull request, then a moderator reviews it. If a check fails, the pull request gets a label; the [failure guide](https://github.com/microsoft/winget-pkgs/blob/master/doc/ValidationFailureGuide.md) explains each one. A pull request that waits 10 days for an answer from you is closed.

`winget install --manifest` shows a SmartScreen warning because the installer isn't signed and winget doesn't trust local manifests. winget marks installers from its own catalogue as trusted, so people installing from there shouldn't see it.

## Later versions

The `winget` job in `release.yml` opens a pull request for each new tag. It does nothing until `WINGET_TOKEN` exists and the first version is on winget. If the token has expired, only that job fails; the release itself is already published.

## Choices in the manifests

- `RequireExplicitUpgrade`: ABS2Kindle updates itself, and its installer closes the app if it's open. `winget upgrade --all` therefore leaves it alone, so it can't interrupt a transfer. `winget upgrade TheSingularis.ABS2Kindle` still works.
- `ProductCode` is the Velopack pack id, which is the name of the app's Windows uninstall entry. Velopack updates the version there, so winget sees the right version after a self-update.
- Calibre is mentioned in the install notes, not declared as a dependency, so winget doesn't install a second copy or ask for administrator rights.
