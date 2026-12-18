# Pitfalls

Classes of bug that reviews have caught here. Check every change against them, and add an entry when a review finds a
new class.

- **Docs that run ahead of the code.** A doc tells the reader to run a command or open a file that the repo doesn't
  have at that commit. Check that every command, script and path a doc names exists on the branch, or that the doc says
  when it arrives. Found by the gate in the review setup branch (`CLAUDE.md`'s check command, before `package.json`
  existed).
