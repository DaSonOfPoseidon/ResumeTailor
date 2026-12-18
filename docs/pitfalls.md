# Pitfalls

Classes of bug that reviews have caught here. Check every change against them, and add an entry when a review finds a
new class.

- **Docs and manifests that run ahead of the code.** A doc, npm script or workspace list names a command, file or folder
  that the repo doesn't have at that commit. Check that every one of them exists on the branch, or that a doc says when
  it arrives. Found by the gate in the review setup branch (`CLAUDE.md`'s check command, before `package.json` existed)
  and in the foundation branch (the `apps/web` workspace and the API's `start` script, before their code existed).
