# Papan

**A live whiteboard for one-to-one and small-group tutoring.** Put a workbook PDF, a screenshot or a blank page on the board, send your student one link, and both of you write on it at the same time: in a browser, with no account and no app for the student.

Papan was built for [Padan](https://padan.co.id/), a translation and language-tutoring practice in Indonesia, and is used in its Zoom lessons.

![The board: a workbook page on the left, a black margin on the right for notes](help/img/board.png)

## What it does

- **One permanent link per student.** Make a room once; the student keeps the same link for every lesson.
- **Workbook + margin.** Each page is the PDF page or picture on the left and an empty margin on the right for notes and corrections. The margin can be normal or as wide as the page.
- **Pen, highlighter, text and eraser**, live for everyone, with per-person undo/redo.
- **Who wrote what.** Students type their name once; point near any writing to see who wrote it.
- **Paper:** white or black board, plain, lined, grid or dots, per board or per page.
- **Pages:** add note pages, add more PDFs or images (or paste a screenshot), hide pages you don't need.
- **Download PDF** of every page with everyone's writing, named after the board title.
- **Tutor admin page:** create rooms (or one-click *Instant board*: room, blank page, link copied, board opened), load files, clear, delete, and see who is online.
- **Tidy by default:** material and writing are deleted 7 days after the last edit; the room and its link stay.
- **Dark mode**, phones and tablets (pinch to zoom), and a full [help manual](help/) for students and tutors.

| Admin room list | Board menu | On a phone |
|---|---|---|
| ![Room list](help/img/admin.png) | ![Board menu](help/img/boardmenu.png) | ![Phone](help/img/phone.png) |

## How it is built

Plain HTML, CSS and JavaScript: no build step and no framework. Everything runs in the browser; the backend is [Supabase](https://supabase.com/):

- **Postgres** holds rooms, pages and marks. All writes go through SQL functions in [`supabase/schema.sql`](supabase/schema.sql), which check the room link, the mark shape and the admin rights.
- **Realtime** carries live ink and who is online.
- **Storage** holds the uploaded PDFs and images.
- **Auth** signs in the tutor; students never sign in.

PDFs are drawn with [pdf.js](https://mozilla.github.io/pdf.js/) and the download is built in the browser with [pdf-lib](https://pdf-lib.js.org/). The free Supabase plan is enough for a small practice.

## Set up your own

1. **Create a Supabase project** (free plan is fine).
2. **Create the database.** In the Supabase SQL editor, run [`supabase/schema.sql`](supabase/schema.sql). To clear old boards automatically, turn on the `pg_cron` extension and run [`supabase/cron.sql`](supabase/cron.sql).
3. **Make yourself the tutor.** In Supabase, go to Authentication → Users → Add user (email + password). Then, in the SQL editor:
   ```sql
   insert into public.papan_admins (email) values ('you@example.com');
   ```
4. **Point Papan at your project.** Edit [`config.js`](config.js) with your project URL and anon (publishable) key from Project Settings → API. That key is meant to be public; the database decides what each person may do.
5. **Host the folder** on any static host (GitHub Pages, Netlify, Cloudflare Pages, Nekoweb, …). Only the files at the top level, `admin/` and `help/` are needed; `dev/`, `tests/` and `supabase/` can stay out.
6. Open **`/admin/`**, sign in, and create a room. Send the student the copied link.

Papan works at a sub-path too (for example `example.com/papan/`): every link is relative.

## Try it locally (no Supabase needed)

The tests come with a fake Supabase (in-memory Postgres via [PGlite](https://pglite.dev/), plus a small realtime and storage server):

```sh
cd tests
npm ci
node serve.mjs        # prints a student link and an admin link
```

Open the admin link, then run `localStorage.setItem('papan-mock-admin', 'admin@example.com')` in the browser console and reload to be signed in.

## Tests

```sh
cd tests
npm test              # database, logic and PDF export (Node)
npm run e2e           # the real pages in headless Chrome
```

The browser tests use Google Chrome from its default macOS location; set `CHROME=/path/to/chrome` elsewhere. `node shoot.mjs` retakes the help manual's screenshots and PDF.

## Files

| Path | What it is |
|---|---|
| `index.html`, `*.js` | The board (`?r=<room link>`) |
| `admin/` | The tutor's room list |
| `help/` | The help manual (also as a PDF) |
| `config.js` | Your Supabase project |
| `theme.css`, `theme.js` | Dark/light switch |
| `supabase/` | Database, security rules and cleanup |
| `dev/`, `tests/` | Fake backend and the test suite |

## Licence

[MIT](LICENSE). Made by [Padan](https://padan.co.id/).
