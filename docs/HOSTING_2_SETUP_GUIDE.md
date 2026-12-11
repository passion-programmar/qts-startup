# QTS Hosting #2: Step-by-Step Setup Guide

A second, independent QTS: **its own website and its own database**, built from the **same GitHub code**, with the **same Super Admin login**. Managers on hosting #2 use their own extension zip.

> Diagrams are drawn with Mermaid. They show in GitHub, and in VS Code with the
> "Markdown Preview Mermaid Support" extension (Ctrl+Shift+V opens the preview).

---

## 🗺️ The big picture

```mermaid
flowchart LR
    GH["🐙 GitHub<br/>passion-programmar/qts-startup<br/>branch: main"]

    subgraph H1["🌐 Hosting #1 (today)"]
        V1["▲ Vercel project<br/>qts-job-system.vercel.app"]
        D1[("🐘 Neon database A<br/>today's data")]
        V1 --> D1
    end

    subgraph H2["🌐 Hosting #2 (new)"]
        V2["▲ Vercel project<br/>qts-2.vercel.app"]
        D2[("🐘 Neon database B<br/>own data")]
        V2 --> D2
    end

    GH -- "one push" --> V1
    GH -- "one push" --> V2

    Z1["🧩 Extension zip<br/>(built-in address)"] --> V1
    Z2["🧩 Extension zip<br/>--server=qts-2"] --> V2

    classDef gh fill:#24292f,color:#fff,stroke:#57606a
    classDef web fill:#4f46e5,color:#fff,stroke:#3730a3
    classDef db fill:#059669,color:#fff,stroke:#065f46
    classDef ext fill:#f59e0b,color:#111,stroke:#b45309
    class GH gh
    class V1,V2 web
    class D1,D2 db
    class Z1,Z2 ext
```

| | Hosting #1 | Hosting #2 |
|---|---|---|
| Code | same GitHub repo, `main` | same GitHub repo, `main` |
| Website | `qts-job-system.vercel.app` | `qts-2.vercel.app` |
| Database | Neon A | Neon B (new, separate data) |
| Super Admin | your login | **the same login** |
| Managers, candidates, jobs, bids | its own | its own |
| Extension | normal zip | zip built with `--server=https://qts-2.vercel.app` |

---

## 🧭 Who does what

```mermaid
flowchart TD
    A["🅰 PART A<br/>Neon: new database<br/>👤 you"] --> B["🅱 PART B<br/>Tables + Super Admin<br/>🤖 Claude runs it"]
    B --> C["🅲 PART C<br/>Vercel: new website<br/>👤 you"]
    C --> D["🅳 PART D<br/>Check the site<br/>👤 you"]
    D --> E["🅴 PART E<br/>First settings<br/>👤 you"]
    E --> F["🅵 PART F<br/>Extension zip<br/>🤖 Claude builds it"]
    F --> G(["✅ Hosting #2 live"])

    classDef you fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef claude fill:#fef3c7,stroke:#d97706,color:#78350f
    classDef done fill:#dcfce7,stroke:#16a34a,color:#14532d
    class A,C,D,E you
    class B,F claude
    class G done
```

### 📝 Before you start: your private note

Open your password manager (or a paper note) and prepare 4 empty lines. You fill them during the guide.

```
1. OWNER address    = ………………   (Part A, step A5)
2. RUNTIME password = ………………   (Part A, step A6)
3. RUNTIME address  = ………………   (Part A, step A10)
4. AUTH_SECRET      = ………………   (Part C, step C1)
```

> ⚠️ **Never** paste these into a chat, a screenshot, a commit or an email.

---

## 🅰 PART A: Neon, the new database (≈ 10 min, you)

```mermaid
flowchart TD
    A1["Sign in<br/>console.neon.tech"] --> A2["New Project<br/>qts-2 · PG 18 · Ohio"]
    A2 --> A4["Connect<br/>neondb_owner · pooling ON"]
    A4 --> A5["📋 Copy<br/>OWNER address"]
    A5 --> A7["SQL Editor<br/>create qts_runtime"]
    A7 --> A10["✏️ Build<br/>RUNTIME address"]

    classDef s fill:#ecfdf5,stroke:#059669,color:#064e3b
    class A1,A2,A4,A5,A7,A10 s
```

**A1.** Open **https://console.neon.tech** and sign in.

**A2.** Click **New Project**.

**A3.** Fill in, then click **Create project**:

| Field | Value |
|---|---|
| Project name | `qts-2` |
| Postgres version | **18** |
| Region | **AWS US East 2 (Ohio)** |

**A4.** On the project page, click **Connect** (top right) and choose:

| Option | Value |
|---|---|
| Branch | `production` (or `main`) |
| Database | `neondb` |
| Role | `neondb_owner` |
| Connection pooling | **ON** |

**A5.** Click **Copy** on the address. It looks like this:

```
postgresql://neondb_owner:xxxx@ep-xxxx-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require
```

✔ Check that it contains **`-pooler`**. Save it in your note as **1. OWNER address**. Close the window.

**A6.** Invent a new password: **24+ characters, letters and digits only** (no symbols). Save it as **2. RUNTIME password**.

**A7.** In the left menu, click **SQL Editor**.

**A8.** Paste this. Replace `choose-a-strong-password` with your RUNTIME password and **keep the single quotes**:

```sql
CREATE ROLE qts_runtime LOGIN PASSWORD 'choose-a-strong-password';
GRANT USAGE ON SCHEMA public TO qts_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO qts_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO qts_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO qts_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO qts_runtime;
```

**A9.** Click **Run**. ✔ Expected: success, with no red error.

**A10.** Build the RUNTIME address. Copy your OWNER address and change **only the part before `@`**:

```diff
- postgresql://neondb_owner:OWNERPASS@ep-xxxx-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require
+ postgresql://qts_runtime:RUNTIMEPASS@ep-xxxx-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require
```

Save it as **3. RUNTIME address**.

### 🔐 Why two database users?

```mermaid
flowchart LR
    O["👑 neondb_owner<br/>(OWNER address)"] -- "create / change tables<br/>migrations, seeds" --> DB[("🐘 Database B")]
    R["🔧 qts_runtime<br/>(RUNTIME address)"] -- "read + write rows only<br/>the website" --> DB
    PC["💻 This PC<br/>.env.hosting2"] --> O
    VC["▲ Vercel qts-2"] --> R

    classDef owner fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    classDef run fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef db fill:#059669,color:#fff,stroke:#065f46
    class O,PC owner
    class R,VC run
    class DB db
```

The website only gets the limited user. Even if its address ever leaked, nobody could drop the tables with it.

✅ **Part A done:** your note has lines 1, 2 and 3.

---

## 🅱 PART B: Tables + Super Admin (you make one file, Claude runs it)

```mermaid
sequenceDiagram
    autonumber
    actor You as 👤 You
    participant File as 📄 .env.hosting2
    participant Claude as 🤖 Claude
    participant DB as 🐘 Database B

    You->>File: create file, paste OWNER address + Super Admin login
    You->>Claude: "file ready"
    Claude->>DB: npm run db:migrate (all tables)
    Claude->>DB: npm run db:seed:super-admin (same SA login)
    Claude->>DB: npm run db:seed:prompts (starter prompts)
    Claude-->>You: "done" (no address or password printed)
    You->>File: delete the SUPER_ADMIN_PASSWORD line
```

**B1.** In VS Code, right-click the project folder `qts-job-system` → **New File** → name it exactly:

```
.env.hosting2
```

**B2.** Paste this, fill in your values between the quotes, then save (**Ctrl+S**):

```bash
DATABASE_URL="<1. OWNER address>"
SUPER_ADMIN_DISPLAY_NAME="<your Super Admin display name on hosting #1>"
SUPER_ADMIN_LOGIN_NAME="<your Super Admin login on hosting #1>"
SUPER_ADMIN_PASSWORD="<your Super Admin password on hosting #1>"
```

> ℹ️ This file uses the **OWNER** address, because only the owner can create tables.
> It is **never uploaded to GitHub**: `.gitignore` ignores every `.env*` file.

**B3.** Write to Claude: **`file ready`**

Claude runs these against **database B only**. `.env.local` and hosting #1 are not touched:

```bash
set -a; . ./.env.hosting2; set +a; npm run db:migrate             # all tables
set -a; . ./.env.hosting2; set +a; npm run db:seed:super-admin    # same Super Admin login
set -a; . ./.env.hosting2; set +a; npm run db:seed:prompts        # starter prompts
```

**B4.** When Claude says **done**, delete the line `SUPER_ADMIN_PASSWORD=…` from `.env.hosting2` and save. **Keep the file**: future migrations need it.

✅ **Part B done.**

---

## 🅲 PART C: Vercel, the new website (≈ 10 min, you)

```mermaid
flowchart TD
    C1["🔑 Make<br/>AUTH_SECRET"] --> C3["Add New → Project"]
    C3 --> C4["Import<br/>qts-startup"]
    C4 --> C5["Name: qts-2<br/>Next.js (auto)"]
    C5 --> C6["➕ 6 Environment<br/>Variables"]
    C6 --> C7["🚀 Deploy"]
    C7 --> C10["Production branch<br/>= main"]
    C10 --> C11["🌐 qts-2.vercel.app"]

    classDef s fill:#eef2ff,stroke:#4f46e5,color:#312e81
    class C1,C3,C4,C5,C6,C7,C10,C11 s
```

**C1.** Make the AUTH_SECRET. In the VS Code terminal (Git Bash), run:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"
```

Copy the long line it prints into your note as **4. AUTH_SECRET**.

**C2.** Open **https://vercel.com** and sign in. Use the **same account as hosting #1** if possible.

**C3.** Click **Add New…** → **Project**.

**C4.** Under **Import Git Repository**, find **`qts-startup`** and click **Import**.

> ❓ **Not in the list?** Click **Adjust GitHub App Permissions** → give Vercel access to `qts-startup` → back in Vercel, refresh the page.
> A free Hobby account cannot import a *private repo of a GitHub organization*. In that case use the same Vercel account as hosting #1.

**C5.** On **Configure Project**:

| Field | Value |
|---|---|
| Project Name | `qts-2` → becomes `qts-2.vercel.app` |
| Framework Preset | **Next.js** (chosen automatically, leave it) |
| Root Directory / Build settings | **don't change** |

**C6.** On the same screen, open **Environment Variables**. For each row: type the Name, paste the Value, click **Add**.

| # | Name | Value |
|---|---|---|
| 1 | `DATABASE_URL` | **3. RUNTIME address** ⚠️ *not* the owner one |
| 2 | `AUTH_SECRET` | **4. AUTH_SECRET** |
| 3 | `GEMINI_API_KEYS` | Gemini keys, comma-separated, **no spaces** |
| 4 | `GROQ_API_KEYS` | Groq keys, comma-separated |
| 5 | `NEON_API_KEY` | *optional*: Neon → organization Settings → API keys |
| 6 | `NEON_PROJECT_ID` | *optional*: Neon → qts-2 → Settings → General → Project ID |

> 💡 New Gemini/Groq keys (from other Google/Groq projects) give hosting #2 its **own free limits**.
> The same keys work too, but then both hostings share one limit.
>
> 🚫 Do **not** add `SUPER_ADMIN_*`, `PDF_CHROME_EXECUTABLE_PATH` or `OPENAI_API_KEY`: those are for this PC only.

**C7.** Click **Deploy** and wait 1–2 minutes.

```mermaid
flowchart LR
    D["🚀 Deploy"] --> Q{Build}
    Q -- "🟢 Congratulations" --> OK["Continue to Dashboard"]
    Q -- "🔴 red" --> L["Open the build log"]
    L --> FIX["Settings → Environment Variables<br/>fix the missing / misspelled one"]
    FIX --> RD["Deployments → ⋯ → Redeploy"]
    RD --> Q

    classDef ok fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef bad fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    class OK ok
    class L,FIX,RD bad
```

**C8.** Click **Continue to Dashboard**.

**C9.** **Settings → Environment Variables**: for each variable, click **⋯ → Edit**, tick **Sensitive**, then **Save**. (If Sensitive can't be ticked after creation, leave it.)

**C10.** **Settings → Environments → Production** (older screens: **Settings → Git**). The **Branch** must be **`main`**.

> ℹ️ `vercel.json` already blocks every other branch, so there are **no Preview builds**.

**C11.** **Settings → Domains**: write down `https://qts-2.vercel.app`.

> ⚠️ Always use this short address. Never use the long address of a single deployment: Vercel protects those and the extension can't reach them.

✅ **Part C done.**

---

## 🅳 PART D: Check the new website (2 min, you)

```mermaid
flowchart TD
    D1["🩺 /api/extension/auth/health"] -->|"{#quot;success#quot;:true}"| D2["🔐 /login as Super Admin"]
    D2 -->|"pages open"| D3["⚙️ System guide →<br/>Environment variables"]
    D3 -->|"All settings OK<br/>role qts_runtime"| OK(["✅ Site healthy"])
    D1 -.->|"error"| X["❌ Check C6 / Redeploy"]
    D2 -.->|"login fails"| Y["❌ Part B not finished?<br/>wrong SA login?"]
    D3 -.->|"red line"| Z["❌ Fix what it says<br/>→ Redeploy"]

    classDef ok fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef bad fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    class OK ok
    class X,Y,Z bad
```

**D1.** Open `https://qts-2.vercel.app/api/extension/auth/health`
✔ Expected: `{"success":true}`

**D2.** Open `https://qts-2.vercel.app/login` and sign in with your **Super Admin** login and password, the **same as hosting #1**.
✔ Expected: the Super Admin pages open.

**D3.** **AI settings → System guide → Environment variables**
✔ Expected: **All settings OK**, and DATABASE_URL shows **role qts_runtime**.
✘ A red line says what's wrong: fix it in Vercel → Settings → Environment Variables, then Deployments → **Redeploy**.

✅ **Part D done.**

---

## 🅴 PART E: First settings on hosting #2 (you, as Super Admin)

```mermaid
flowchart TD
    E1["📊 Gemini usage<br/>limits + Model test"] --> E2["⚙️ AI settings → General<br/>time zone, skip sites"]
    E2 --> E3["📝 AI settings → Prompts<br/>copy from hosting #1"]
    E3 --> E4["🏷️ Categories"]
    E4 --> E5["👥 People<br/>add Managers"]
    E5 --> E6["🎛️ Super Admin → Managers<br/>switches · Hosting link EMPTY"]
    E6 --> E7["🧑‍💼 Managers add<br/>candidates"]

    classDef s fill:#fdf4ff,stroke:#a21caf,color:#581c87
    class E1,E2,E3,E4,E5,E6,E7 s
```

Do them **in this order**:

| Step | Where | What |
|---|---|---|
| **E1** | **Gemini usage** | Set the limits per model, then click **Model test**. 🟢 Green = Gemini and Groq both work. |
| **E2** | **AI settings → General** | Job time zone; the sites Get JD skips. |
| **E3** | **AI settings → Prompts** | Open hosting #1 in another tab and copy **each** prompt: Get JD check (with the matching + label rules), ChatGPT résumé + cover letter, answer prompts. The seed only gave starter versions. |
| **E4** | **Categories** | The same names and colours as hosting #1. |
| **E5** | **People** | Add each Manager: display name, login, password. |
| **E6** | **Super Admin → Managers** | Each Manager's switches (Apply, ChatGPT URL, …). ⚠️ Leave **Hosting link empty**. |
| **E7** | each Manager, on `qts-2.vercel.app` | Add candidates: profile, work history, **Label**, **Matching Keywords**, LinkedIn/Djinni status. |

> ⚠️ **Hosting link stays empty on both hostings.**
> Empty = "the address built into the zip". A hosting #2 Manager then always stays on hosting #2.
> Never point a hosting #1 Manager at hosting #2: their account doesn't exist in database B → **Configuration Error**.

✅ **Part E done.**

---

## 🅵 PART F: The extension for hosting #2

```mermaid
flowchart TD
    F1["🤖 Claude builds<br/>--server=qts-2 zip"] --> F2["📦 Unzip to<br/>C:\QTS-2"]
    F2 --> F3["🧩 chrome://extensions<br/>Developer mode ON"]
    F3 --> F4["📂 Load unpacked<br/>C:\QTS-2"]
    F4 --> F5["🔐 Panel → Sign in<br/>(hosting #2 login)"]
    F5 --> F6["📁 Tools → Apply PDFs folder<br/>QTS_Resume"]
    F6 --> OK(["✅ Ready to work"])

    classDef s fill:#fffbeb,stroke:#d97706,color:#78350f
    classDef ok fill:#dcfce7,stroke:#16a34a,color:#14532d
    class F1,F2,F3,F4,F5,F6 s
    class OK ok
```

**F1.** Write to Claude: **`build qts-2 zip`**
Or run it yourself:

```bash
npm run build:extension -- --server=https://qts-2.vercel.app
```

Result: `dist\qts-extension-<version>.zip`, with hosting #2's address built in.

**F2.** On **each hosting #2 Manager's PC**:

1. Unzip it into a **new folder**, e.g. `C:\QTS-2\`.
2. Open Chrome → `chrome://extensions` → turn on **Developer mode** (top right).
3. Click **Load unpacked** → choose `C:\QTS-2\`.
4. Open any web page → **QTS panel** → **Sign in** with the Manager's **hosting #2** login.
5. Panel → **Tools** → **Apply PDFs folder** → choose the **QTS_Resume** folder.

> ⚠️ **One Chrome profile = one QTS hosting.** Both zips are the same extension (same ID).
> Someone who needs both uses **two Chrome profiles**.
>
> 🔁 For updates, load the new zip over the old folder, or click **Reload**. **Never Remove** the extension: that deletes its sign-in and the QTS_Resume folder choice.

✅ **Part F done: hosting #2 is live.** 🎉

---

## 🔁 From now on: every update

```mermaid
flowchart TD
    CH["🛠️ Code change ready"] --> M{"Needs a<br/>database migration?"}
    M -- yes --> MA["🐘 migrate database A<br/>(.env.local)"]
    MA --> MB["🐘 migrate database B<br/>(.env.hosting2)"]
    MB --> P
    M -- no --> P["👤 you say #quot;push#quot;"]
    P --> GH["🐙 GitHub main"]
    GH --> V1["▲ qts-job-system ✔"]
    GH --> V2["▲ qts-2 ✔"]
    V1 --> CK["🩺 check /login on BOTH"]
    V2 --> CK
    CK --> Z{"New extension<br/>version?"}
    Z -- yes --> ZZ["📦 2 zips:<br/>normal + --server=qts-2"]
    Z -- no --> END(["✅ done"])
    ZZ --> END

    classDef db fill:#059669,color:#fff,stroke:#065f46
    classDef web fill:#4f46e5,color:#fff,stroke:#3730a3
    classDef ext fill:#f59e0b,color:#111,stroke:#b45309
    class MA,MB db
    class V1,V2 web
    class ZZ ext
```

| Rule | Why |
|---|---|
| A migration runs on **both** databases **before** the push | One push updates both websites; new code on an un-migrated database breaks it. |
| Check `/login` on **both** sites after a push | Both deploy from the same push. |
| **Two zips** for every new extension version | Each zip carries its own hosting address. |
| Keep `.env.hosting2` on this PC | It's how database B gets migrated. |

---

## 🧯 Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Vercel build is red | A variable is missing or misspelled | Settings → Environment Variables → fix → **Redeploy** |
| `/login` works but Super Admin login fails | Part B not run, or a different login typed in `.env.hosting2` | Ask Claude to check; the SA seed creates only one Super Admin |
| System guide says DATABASE_URL is **neondb_owner** | The OWNER address went to Vercel | Put the **RUNTIME** address in Vercel → Redeploy |
| Extension shows **Configuration Error** | A Hosting link points to a hosting where this Manager doesn't exist | Clear the Hosting link on Super Admin → Managers |
| Extension signs in to the wrong site | The wrong zip is loaded | Load the `--server=qts-2` zip for hosting #2 Managers |
| Get JD / Ask AI answers "limit reached" | Both hostings share the same AI keys | Give hosting #2 its own Gemini/Groq keys |
| Repo not listed in Vercel | Vercel has no access to it | **Adjust GitHub App Permissions**, or use hosting #1's Vercel account |

---

## ✅ Final checklist

- [ ] **A:** Neon project `qts-2` created
- [ ] **A:** OWNER address, RUNTIME password, RUNTIME address saved privately
- [ ] **A:** `qts_runtime` user created (SQL ran without errors)
- [ ] **B:** `.env.hosting2` created → "file ready" → Claude says done
- [ ] **B:** `SUPER_ADMIN_PASSWORD` line removed from `.env.hosting2`
- [ ] **C:** Vercel project `qts-2` deployed (green), Production branch = `main`
- [ ] **C:** `DATABASE_URL` on Vercel = **RUNTIME** address
- [ ] **D:** health = `{"success":true}`, Super Admin login works, **All settings OK**
- [ ] **E:** Gemini Model test green, prompts copied, categories, Managers, candidates
- [ ] **E:** Hosting link **empty** for every Manager
- [ ] **F:** `--server=qts-2` zip built and loaded on each hosting #2 Manager's PC
- [ ] 🎉 First Get JD → Generation → Apply on hosting #2 works
