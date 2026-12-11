# 🎵 Music Generator — Full-Stack AI Music SaaS

An end-to-end AI music platform where users describe a song in plain English and receive a
fully generated track, AI-written lyrics, and custom album artwork — complete with auth,
credits, payments, a public discovery feed, and a global audio player.

---

## ✨ What it does

- **Text-to-music generation** powered by [ACE-Step](https://github.com/ace-step/ACE-Step) on
  serverless NVIDIA L40S GPUs.
- **Three creation modes**
  - **Simple** — describe a song and let the AI write everything.
  - **Custom lyrics** — bring your own lyrics and style tags.
  - **AI lyrics** — describe the lyrics you want and the LLM writes them.
- **LLM-assisted songwriting** with Qwen2-7B-Instruct for prompt engineering, lyric writing,
  and automatic genre/category tagging.
- **AI album art** generated with SDXL-Turbo for every track.
- **Async generation pipeline** with Inngest — queued jobs, per-user concurrency, retries,
  failure handling, and status tracking.
- **Credit-based usage** — 10 credits per generation, with credit packs purchased through
  Polar checkout and topped up via signed webhooks.
- **Authentication** with email/password and Google OAuth via Better Auth.
- **Discover feed** with trending tracks, genre sections, likes, and play counts.
- **Global audio player** with play/pause, seek, volume, and download.
- **Private-by-default storage** — audio and artwork live in S3 and are served through
  short-lived presigned URLs.

---

## 🏗️ Architecture

The system is split into three application planes — web, orchestration, and inference — on top
of managed data and platform layers. GPU work never runs inside the request/response cycle, and
each layer has a single responsibility with a narrow, typed contract to the others.

| Plane | Responsibility | Technology |
| --- | --- | --- |
| **Web / API** | UI, sessions, input validation, persistence, URL signing | Next.js 15, React 19, Server Actions |
| **Orchestration** | Durable job state, retries, concurrency, status transitions | Inngest |
| **Inference** | LLM, music, and image generation plus S3 upload | Modal, ACE-Step, Qwen2, SDXL |
| **Data** | Relational metadata and generation state | PostgreSQL + Prisma |
| **Platform services** | Identity and payments | Better Auth, Polar |

### System topology

```mermaid
flowchart LR
    U[Browser] -->|Session cookie| N[Next.js 15 App Router<br/>React 19 · Tailwind · shadcn/ui]

    N -->|Server Actions| DB[(PostgreSQL<br/>Prisma ORM)]
    N -->|enqueue event| ING[Inngest]
    ING -->|read song + credits| DB
    ING -->|POST · Modal proxy auth| MODAL[Modal Serverless GPU<br/>NVIDIA L40S]

    MODAL --> QWEN[Qwen2-7B-Instruct<br/>prompts · lyrics · tags]
    MODAL --> ACE[ACE-Step<br/>text-to-music]
    MODAL --> SDXL[SDXL-Turbo<br/>album art]

    MODAL -->|upload WAV + PNG| S3[(AWS S3)]
    N -->|presigned GET| S3
    U -->|stream audio| S3

    U -->|checkout| POLAR[Polar Payments]
    POLAR -->|order.paid webhook| N
    N -->|increment credits| DB
```

### Component responsibilities

**Web / API plane — Next.js App Router**

- Server Components fetch data directly through Prisma and redirect unauthenticated users.
- Server Actions handle every mutation: queueing a song, renaming, publishing, liking, and
  issuing playback URLs.
- The UI is a responsive, sidebar-based app with a discover feed (`/`), a creation workspace
  (`/create`), auth screens, and a billing portal route.
- A Zustand store holds the currently playing track so the global `<SoundBar />` can play audio
  across page navigation without re-fetching inside each page.

**Orchestration plane — Inngest**

- The web tier never calls the GPU inside the request/response cycle. It emits a
  `generate-song-event` and returns immediately, keeping page latency independent of inference
  latency.
- `generateSong` is composed of named, durable steps. Each `step.run` result is checkpointed, so
  a retry resumes from the failed step instead of repeating completed work or double-charging.
- A concurrency key of `event.data.userId` caps each user at one active generation, while the
  queue absorbs bursts from other users.
- A failure handler marks the song as `failed` even when the function exhausts its retries.

**Inference plane — Modal**

- A single `MusicGenServer` class owns all three models. `@modal.enter()` runs once per
  container and loads ACE-Step (bfloat16), Qwen2-7B-Instruct, and SDXL-Turbo (fp16) into GPU
  memory, so per-request latency excludes model loading.
- The Modal image clones ACE-Step at build time, installs `ffmpeg` for audio handling, and
  installs the Python dependencies. Model weights and the Hugging Face cache live on Modal
  Volumes, avoiding repeated multi-gigabyte downloads during cold starts.
- Three FastAPI endpoints expose the generation modes, each protected by Modal proxy auth so
  only the application can invoke GPU work.
- Requests and responses are Pydantic models. A field validator clamps `audio_duration` to
  **15–60 seconds**, preventing oversized renders before any GPU time is spent.
- The application-facing endpoints never return binary media. The worker uploads WAV and PNG
  files to S3 and returns only the object keys, keeping response payloads small.

**Data plane — PostgreSQL + S3**

- PostgreSQL stores identities, songs, generation parameters, statuses, likes, categories, and
  S3 object keys. Large blobs never enter the database.
- The bucket is private. The web tier signs short-lived `GetObject` URLs on demand, and song
  queries are scoped to the owner or to published tracks.
- Play counts and likes are relational counters/joins, making the discover feed a normal Prisma
  query rather than a second data store.

**Platform services**

- Better Auth owns sessions and OAuth accounts through a Prisma adapter; the session is
  re-validated inside every Server Action.
- Polar handles checkout, the hosted customer portal, and signed webhooks. An `order.paid`
  webhook maps the purchased product to 10/25/50 credits and increments the user's balance.

### Generation pipeline

```mermaid
sequenceDiagram
    autonumber
    actor U as Browser
    participant W as Next.js Server Action
    participant D as PostgreSQL
    participant I as Inngest
    participant M as Modal GPU (L40S)
    participant Q as Qwen2-7B
    participant A as ACE-Step
    participant S as SDXL-Turbo
    participant B as AWS S3

    U->>W: Submit song description
    W->>D: INSERT Song (status = queued)
    W->>I: Emit generate-song-event
    W-->>U: Refresh track list
    I->>D: Load song + user credits
    I->>D: status = processing
    I->>M: POST endpoint + proxy auth
    M->>Q: Generate tags / lyrics / categories
    Q-->>M: Prompt tags + structured lyrics
    M->>A: Synthesize audio (15–60s)
    A-->>M: WAV file
    M->>S: Render album art
    S-->>M: PNG file
    M->>B: Upload WAV + PNG
    M-->>I: s3_key, cover_image_s3_key, categories
    I->>D: Save keys + connect categories
    I->>D: Decrement 10 credits
    U->>W: Refresh feed / track list
    W->>B: Request presigned URL
    U->>B: Stream audio
```

1. **Queue** — a Server Action authenticates the session, creates a `Song` with
   `status = "queued"`, and emits the Inngest event.
2. **Authorize** — the worker loads the song and user, and branches to the correct endpoint and
   request body based on which fields were supplied.
3. **Gate** — with fewer than 10 credits, the song moves to `no credits` and no GPU call is made.
4. **Generate** — the worker sets `processing`, invokes Modal, and waits on the durable step.
5. **Persist** — returned S3 keys and LLM categories are written back; credits are decremented
   only after a successful response.
6. **Play** — the client requests a presigned URL, which increments the listen count and streams
   directly from S3.

### Three generation modes

The UI collects different inputs, but all modes converge on the same worker and the same
`generate_and_upload_to_s3` function.

| Mode | User provides | Modal endpoint | LLM work |
| --- | --- | --- | --- |
| **Simple** | A free-form song description | `generate_from_description` | Rewrites the description into audio tags; writes full lyrics |
| **Custom lyrics** | Style tags + finished lyrics | `generate_with_lyrics` | Tags come directly from the user; lyrics are used as-is |
| **AI lyrics** | Style tags + a description of the lyrics | `generate_with_described_lyrics` | Writes structured lyrics (verse/chorus/bridge) from the description |
| **Instrumental** | Any mode + toggle | Same endpoint | Lyrics are replaced with the `[instrumental]` marker |

Category tags are generated in every mode and persisted as a many-to-many `Category` relation,
which powers the genre rows on the discover page.

### Reliability and state model

- **Song lifecycle:** `queued → processing → processed`, with terminal `failed` and
  `no credits` states rendered explicitly in the track list.
- **Failure isolation:** an Inngest `onFailure` handler marks the song as `failed`; a non-OK
  Modal response also marks it failed and skips credit deduction.
- **Idempotent-by-design steps:** the credit deduction step runs only after a successful
  generation step, so transient inference failures never consume credits.
- **Queue fairness:** per-user concurrency prevents a single account from occupying every GPU
  worker.
- **Graceful degradation:** missing S3 keys render placeholder artwork and disable playback
  rather than breaking the feed.

### Security and access boundaries

- Session cookies are validated on the server; protected routes redirect, and every mutation
  re-checks the session before touching the database.
- Song lookups are constrained to `userId = session.user.id` or `published = true`, preventing
  cross-tenant access.
- The S3 bucket has no public objects; presigned URLs expire after one hour.
- Modal endpoints require proxy authentication headers, and Polar webhooks are verified with a
  shared secret.
- All environment variables are schema-validated at build time with Zod, so a missing key fails
  fast instead of surfacing as a runtime error.

### Cost and scale controls

- Audio length is clamped server-side to 15–60 seconds per track.
- GPU containers scale to zero after a short idle window, and warm model state is reused only
  while a container is alive.
- The LLM and image models run on the same GPU container as the music model, avoiding a second
  cold start per song.
- The discover feed is bounded (`take: 100`) and grouped in memory, keeping the feed query cheap
  as the catalog grows.

---

## 🧰 Tech stack

| Layer | Technologies |
| --- | --- |
| **Frontend** | Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS v4, shadcn/ui, Radix UI, Lucide |
| **State** | Zustand (global audio player) |
| **Backend API** | Next.js Server Actions, Route Handlers |
| **Auth** | Better Auth (email/password + Google OAuth), Prisma adapter |
| **Database** | PostgreSQL, Prisma ORM |
| **Background jobs** | Inngest (event-driven functions, steps, retries, concurrency keys) |
| **AI inference** | Modal (serverless GPU), ACE-Step, Qwen2-7B-Instruct, SDXL-Turbo, PyTorch, Diffusers, Transformers |
| **Storage** | AWS S3 + pre-signed URLs |
| **Payments** | Polar (checkout, customer portal, signed webhooks) |
| **Tooling** | ESLint, Prettier, Zod + `@t3-oss/env-nextjs` for type-safe env validation |

---

## 🧠 Engineering highlights

- **Serverless GPU inference with warm model reuse** — ACE-Step, Qwen2-7B, and SDXL-Turbo are
  loaded once per container via Modal's `@modal.enter()`, with Hugging Face and model weights
  cached on Modal Volumes to avoid cold-start downloads.
- **Cost-aware generation** — audio duration is clamped server-side to **15–60 seconds** so no
  request can produce an unbounded (and expensive) render; `scaledown_window=15` lets GPU
  containers scale to zero quickly.
- **Durable async workflows** — Inngest steps make the pipeline resumable and observable:
  credit check → status update → inference call → persistence → credit deduction. Failures mark
  songs as `failed`, and credits are never charged for failed generations.
- **Per-user concurrency control** — a concurrency key on `userId` prevents a single account
  from monopolizing the GPU queue.
- **Private media at scale** — S3 objects are never public; the server issues 1-hour presigned
  URLs, and playback counts are incremented on access.
- **End-to-end type safety** — Zod-validated environment variables at build time, typed Prisma
  models, typed Server Actions, and typed AI request/response contracts (Pydantic on the Modal
  side).
- **Monetization loop** — Polar checkout → signed `order.paid` webhook → credit increment →
  credit-gated generation, with a hosted customer portal for billing self-service.

---

## 📁 Repository structure

```
music_generator/
├── backend/                     # Modal GPU inference service (Python)
│   ├── main.py                  # Modal app, endpoints, model loading, S3 upload
│   ├── prompts.py               # LLM prompt templates for tags + lyrics
│   └── requirements.txt
│
├── frontend/                    # Next.js application
│   ├── prisma/schema.prisma     # User, Song, Like, Category, Auth models
│   ├── src/
│   │   ├── app/
│   │   │   ├── (main)/          # Discover feed, Create, Customer portal
│   │   │   ├── (auth)/auth/     # Sign in / sign up / account settings
│   │   │   └── api/             # Better Auth + Inngest handlers
│   │   ├── actions/             # Server Actions: generation, likes, rename, publish
│   │   ├── components/          # Player, sidebar, create panel, song cards, UI kit
│   │   ├── inngest/             # Client + durable generation function
│   │   ├── lib/                 # Auth server/client setup
│   │   ├── server/db.ts         # Prisma singleton
│   │   └── stores/              # Zustand player store
│   └── .env.example
│
└── README.md
```

---

## 🚀 Running locally

### Prerequisites

- Node.js 20+ and npm
- Python 3.12+ (for the Modal backend)
- PostgreSQL (or Docker)
- Accounts/keys for: [Modal](https://modal.com), AWS S3, [Polar](https://polar.sh)
- (Optional) Google OAuth credentials

### 1. Frontend

```bash
cd frontend
npm install
cp .env.example .env      # then fill in the values
npx prisma db push        # create the schema
npm run dev               # http://localhost:3000
```

Start the Inngest dev server in a second terminal so background jobs execute locally:

```bash
npx inngest-cli@latest dev -u http://localhost:3000/api/inngest
```

> Tip: `./start-database.sh` spins up a local Postgres container via Docker (WSL on Windows).

### 2. Backend (Modal)

```bash
cd backend
python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install modal
modal setup

# Create the secret used by the Modal app
modal secret create music-gen-secret \
  AWS_ACCESS_KEY_ID=... \
  AWS_SECRET_ACCESS_KEY=... \
  AWS_REGION=... \
  S3_BUCKET_NAME=...

modal deploy main.py
```

`modal deploy` prints the public URLs for the three generation endpoints. Put those URLs in the
frontend environment variables below.

### 3. Environment variables

| Variable | Where | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | frontend | PostgreSQL connection string |
| `BETTER_AUTH_SECRET` | frontend | Session signing secret |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | frontend | Google OAuth (optional) |
| `MODAL_KEY` / `MODAL_SECRET` | frontend | Modal proxy auth for endpoints |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY_ID` | frontend + Modal | S3 credentials |
| `AWS_REGION` / `S3_BUCKET_NAME` | frontend + Modal | S3 target bucket |
| `GENERATE_FROM_DESCRIPTION` | frontend | Modal URL — simple mode |
| `GENERATE_WITH_LYRICS` | frontend | Modal URL — custom lyrics mode |
| `GENERATE_FROM_DESCRIBED_LYRICS` | frontend | Modal URL — AI lyrics mode |
| `POLAR_ACCESS_TOKEN` / `POLAR_WEBHOOK_SECRET` | frontend | Checkout + webhook verification |

> ⚠️ Never commit real credentials. Use `.env` locally and your host's secret manager in
> production. The committed `backend/main.py` currently contains a Modal proxy token that
> should be **rotated and moved to environment variables** before any future deployment.

---

## 🗄️ Data model (core)

| Model | Purpose |
| --- | --- |
| `User` | Auth identity, `credits` balance, owned songs, likes |
| `Song` | Prompt/lyrics inputs, generation params, S3 keys, status, publish flag, listen count |
| `Like` | Composite `(userId, songId)` join for likes |
| `Category` | LLM-generated genres linked many-to-many to songs |
| `Session` / `Account` / `Verification` | Better Auth persistence |

Song statuses: `queued → processing → processed`, with terminal `failed` and `no credits`
states surfaced in the UI.

---

## 🎯 Resume pitch

**AI Music Generator — Full-Stack SaaS** · Next.js · TypeScript · PostgreSQL · Inngest · Modal · AWS

- Built a production-style AI music SaaS that turns natural-language descriptions into complete
  songs with AI-generated lyrics and album art, using ACE-Step, Qwen2-7B, and SDXL-Turbo on
  serverless NVIDIA L40S GPUs.
- Designed an event-driven generation pipeline with Inngest featuring durable steps, per-user
  concurrency limits, retry/failure handling, and credit deduction only on successful renders.
- Implemented credit-based monetization with Polar checkout and signed webhooks, plus Better Auth
  sessions with email/password and Google OAuth.
- Kept media private and scalable by storing audio/artwork in S3 and serving it through
  short-lived presigned URLs, while tracking play counts and likes in PostgreSQL via Prisma.
- Enforced server-side cost controls (duration clamping, warm model reuse, scale-to-zero GPU
  containers) and built a responsive Next.js 15 / React 19 UI with a global Zustand audio player.

*Adjust the wording to match the role you're targeting — the bullets above are intentionally
specific and verifiable against this codebase.*

---

## ⚠️ Known limitations

- No automated test suite or CI pipeline yet.
- Generation is capped at 60 seconds per track.
- A Modal proxy credential is hardcoded in the backend and should be rotated/removed.
- Credit packs and Polar product IDs are hardcoded in `src/lib/auth.ts`.

## 🛣️ Possible next steps

- Add unit/integration tests and a GitHub Actions CI pipeline.
- Move all secrets to environment variables and rotate the exposed Modal token.
- Stream live generation progress instead of polling.
- Add rate limiting and abuse protection on top of the credit system.
- Add waveform previews, playlists, and social sharing.
- Add observability (structured logging, error tracking, generation latency metrics).

---

## 📄 License

This project is provided for portfolio and educational purposes.
