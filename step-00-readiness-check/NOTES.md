# Step 00: Readiness Check

## Tool Versions

- Node.js: v24.21.0
- npm: 11.19.0
- git: 2.43.0
- wrangler: 4.170.0

## Permission Rules Set

- Deny: `git push`
- Deny: `git commit`
- Deny: `git tag`
- Deny: `npx wrangler deploy`

## Seven Checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Pending | I will commit, tag and push in GitHub Desktop myself. Read: nothing yet. |
| 2. The terminal | Partly | Versions and export test done, the new-terminal reason was explained to me. Read: nothing yet. |
| 3. Reading TypeScript | Partly | Answers were explained to me. Read: nothing yet. |
| 4. HTTP, JSON and APIs | Yes | Ran curl and read the output. Read: nothing. |
| 5. SQL basics | Partly | Answer was explained to me. Read: nothing yet. |
| 6. Keeping secrets safe | Yes | Found .dev.vars lines in .gitignore. Read: nothing. |
| 7. Working with Claude | Yes | Set deny rules for git push, git commit, git tag and wrangler deploy, and checked GitHub Desktop shows no commits I did not make. Read: nothing. |

## Reflection

**What I learned:** I learned that an environment variable only lives in the terminal session where it was set, so a new terminal window can't see it. I also learned that when Claude says it can do something, that is not a permission. The real permissions live in Claude Code's settings (`/permissions`), so I added `git push`, `git commit`, `git tag` and `npx wrangler deploy` to the Deny list.

**What was hard and how I got past it:** It surprised me that `.claude/settings.local.json` showed up in the Changes tab, because I expected it to be ignored automatically. I added it to `.git/info/exclude` so it stays on my computer and can't be committed. SQL's `WHERE` and `GROUP BY` order and some of the TypeScript answers needed explaining, so I marked those checks "Partly".

**What I will learn next on my own:** I will read the book's TypeScript sections (13.3, 14.2, 14.4) and SQL sections (19.2, 19.3) myself, then retake those tests. Before Step 1, I will re-check my tool versions and permissions.