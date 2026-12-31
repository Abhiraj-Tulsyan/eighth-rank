# Snap Store delivery

The workflow takes the exact amd64 DEB from the public [GitHub release](https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/latest). It verifies the release tag, attestation, workflow identity, asset digest and release checksum before rendering the Snapcraft project. The recipe downloads the same URL with the verified digest pinned. Test builds on pull requests exercise packaging against the latest published release. They contain the released program, so test app code changes separately.

Use the generated snap-project directory with Snapcraft 9 on a clean Ubuntu 24.04 machine. The launcher uses SNAP_USER_COMMON to keep a single database between revisions. Test the packaged app and Stockfish and verify that refreshing preserves a saved game. An existing DEB installation uses a separate profile.

By default Actions only produces a build artifact. To upload future published releases for review, set the repository variable SNAP_REVIEW_UPLOAD to true and supply a restricted SNAPCRAFT_STORE_CREDENTIALS secret with upload permission only for eighth-rank. Keep personal credentials local. No channel is selected in the workflow. Manual and pull request runs never upload to the Store.

Check the review outcome in the publisher dashboard. Test the approved revision in candidate before promoting the same revision to stable. Review the rollout of required updates with the online compatibility check. A successful upload alone does not reach installed clients. The store client installs updates after publication.
