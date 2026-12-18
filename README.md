# ResumeTailor

A self-hosted web app that tailors a resume to a job posting without making anything up. Every claim in a finished
document has to trace back to a fact you approved.

**Status: in development.** It isn't usable yet.

## How it works

1. Import a resume. The app turns it into separate facts, and you approve, edit or reject each one.
2. Paste a job posting. The app lists its requirements and shows which ones your approved facts support.
3. Get a tailored draft. Code checks and a second AI model compare each line with the facts behind it.
4. Approve the draft and download the PDF. Finished versions never change.

It can use local or paid AI models. It never switches from a local model to an external one without asking you first.

## Stack

TypeScript, NestJS, Angular and PostgreSQL, deployed with Docker Compose.
