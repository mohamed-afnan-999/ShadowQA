# ShadowQA

ShadowQA is an automated Quality Assurance pipeline built to evaluate recruiter performance and regulatory compliance through advanced AI audio transcription and semantic analysis.

This system utilizes the **Model Context Protocol (MCP)** to expose sophisticated audio-processing and database-querying tools to external AI agents, utilizing Groq's high-speed LPU inference engine and MongoDB Atlas for zero-cost, scalable execution.

## 🧠 Core Architecture & Capabilities

The architecture resolves the complex challenge of "semantic shadow reconstruction"—auditing strictly one-sided audio recordings by inferring candidate responses from recruiter affirmations using advanced Prompt Engineering.

*   **Frontend (Client):** A React.js Single Page Application (SPA) providing a conversational interface, a dynamic QA Compliance Checklist manager, and real-time per-run SSE (Server-Sent Events) pipeline telemetry. (`client/src/pages/LandingPage.jsx` is an inactive preview component and is not wired into the active router/app.)
*   **Backend (Server):** An Express.js / Node.js backend executing a multi-stage pipeline inside an isolated per-run temp directory (`os.tmpdir()/shadowqa-<runId>`):
    *   **Concurrent Audio Ingestion:** Validates remote URLs (SSRF protection) and downloads partitioned audio chunks from Google Drive APIs.
    *   **Media Optimization:** Uses FFmpeg to stitch chunks, normalize to 16kHz mono 64kbps MP3, and split files exceeding 20 MB so Whisper stays safely under Groq's 25 MB upload limit.
    *   **Speech-to-Text:** Leverages Groq's `whisper-large-v3-turbo` model for high-velocity transcription while preserving segment timestamps and inter-turn silence pauses (`[unheard pause: X.Xs]`).
    *   **Semantic Auditing:** Uses Groq's fallback model chain (`openai/gpt-oss-120b`, `qwen/qwen3.6-27b`, `openai/gpt-oss-20b`) to isolate formal interview segments and strictly grade the interaction (`PASS`, `FAIL`, `INSUFFICIENT_EVIDENCE`, `NOT_APPLICABLE`) against a dynamic, MongoDB-backed checklist.
    *   **Stateless MCP Integration:** Implements `StreamableHTTPServerTransport` to securely expose the audit pipeline and historical database querying as tools to AI orchestration agents.
    *   **Dynamic Rule Engine:** A full-stack React and MongoDB interface allows managers to add, edit, or delete QA compliance criteria on the fly. These rules are instantly and dynamically injected into the LLM's prompt context, allowing the system to adapt to new company policies without touching the underlying codebase.

## 📂 Project Structure

```text
ShadowQA/
├── client/                         # React Frontend Application
│   ├── public/                     # Static assets (index.html)
│   ├── src/                        # UI Components and Styling
│   │   ├── pages/LandingPage.jsx   # Inactive preview component (not mounted)
│   │   ├── App.jsx                 # Main Chat Interface, SSE & Orchestration
│   │   ├── QAChecklistAdmin.jsx    # Dynamic MongoDB Checklist Manager
│   │   └── ...                     # CSS files (App.css, index.css)
│   └── package.json            
├── server/                         # Express/Node.js Backend
│   ├── services/                   # Core Pipeline Logic
│   │   ├── audioFetcher.js         # SSRF-safe Axios concurrent chunk downloading
│   │   ├── audioStitcher.js        # FFmpeg chunk stitching into isolated temp dirs
│   │   ├── audioService.js         # FFmpeg 16kHz mono optimization, >20MB split & Whisper STT
│   │   ├── auditPipeline.js        # Isolation, compliance audit & JSON/Zod validation
│   │   ├── fallbackModelSelector.js # Groq model fallback chain with transient retries
│   │   ├── progressEmitter.js      # Per-run scoped SSE progress emitter
│   │   └── dbService.js            # MongoDB connection caching & CRUD
│   ├── Tools/                      # MCP Tool Definitions (Zod Schemas)
│   ├── tests/                      # Automated offline Node test suite
│   ├── main.js                     # Express Router & HTTP Streaming Transport
│   ├── mcpServer.js                # MCP Server Instantiation
│   └── package.json            
├── .env.example                    # Template for environment variables
├── .gitignore                      # Git exclusion rules
└── README.md                       # Project Documentation
```

Note: Ephemeral audio chunks, stitched master files, and optimized/split MP3 files are stored per run in `os.tmpdir()/shadowqa-<runId>` and automatically deleted in a `finally` block after each audit.

## ⚙️ Prerequisites
* To run this project locally, ensure you have the following installed:
* **Node.js** (v18.0.0 or higher recommended)
* **FFmpeg**: Must be installed on your operating system and accessible in your system's PATH (required for fluent-ffmpeg to process audio files).
* **MongoDB Atlas Account**: A free M0 cluster is sufficient.
* **Groq API Key**: Free tier access for Whisper and Llama models.

## 🔑 External Account Setup

Before running the application, you must provision two free-tier accounts to retrieve your API keys:

1. **MongoDB Atlas (Database)**:

   * Go to MongoDB Atlas and create a free account.
   * Deploy a free M0 Cluster.
   * Under "Database Access", create a user and password.
   * Under "Network Access", allow access from anywhere (0.0.0.0/0) for testing.
   * Click "Connect" -> "Drivers" -> "Node.js" and copy the connection string. Replace <password> with your user password. This is your MONGODB_URI.


2. **Groq (AI Inference)**:

   * Go to GroqCloud and create a free account.
   * Navigate to "API Keys" in the left sidebar.
   * Click "Create API Key" and copy the generated string. This is your GROQ_API_KEY.

## 🚀 Setup & Installation
1. **Clone the repository**

         git clone [https://github.com/your-username/ShadowQA.git](https://github.com/your-username/ShadowQA.git)
         cd ShadowQA

2. **Configure Environment Variables**
Copy the provided .env.example file in the server directory to a new file named .env:

         cd server
         cp ../.env.example .env

    Populate the .env file with your actual API keys:

         GROQ_API_KEY=gsk_your_actual_api_key_here
         MONGODB_URI=mongodb+srv://<username>:<password>@cluster.mongodb.net/

3. **Install Backend Dependencies & Start Server**

         # Assuming you are still in the /server directory
         npm install
         node --env-file=.env main.js
   
    The backend will boot on http://localhost:3001.


4. **Install Frontend Dependencies & Start Client**

    Open a new terminal window
    
         cd client
         npm install
         npm start

    The React client will boot on http://localhost:3000.

## 🧪 Running Tests

Run the offline automated test suites for both server and client:

*   **Server tests:**
    ```bash
    cd server
    npm test
    ```
*   **Client tests & production build:**
    ```bash
    cd client
    CI=true npm test -- --watchAll=false
    CI=true npm run build
    ```

## 🧪 Usage Examples

Once both servers are running, access the React UI and try the following End-to-End prompts:
    
### **Run an Audio Audit:**

#### Prompt:  
    Run a full QA audit on this audio file: [Insert Google Drive API Link]

#### **Expected Behavior:**  
The UI will lock, real-time SSE progress indicators will appear, and the AI will output a Markdown-formatted pass/fail compliance summary.

### **Fetch Historical Data:**

#### Prompt: 
    Fetch the historical audit data for [Insert Recruiter Name]

#### Expected Behavior: 
The orchestrator uses the MCP tool to query MongoDB and generates a performance summary based on past audit scores.

### Manage QA Criteria (Dynamic Prompting):

#### Action:
Use the yellow "⚙️ Checklist Manager" sidebar on the left side of the UI. Add a new rule like "**_Did the recruiter ask for a counter-offer?_**"

#### Expected Behavior: 
The new rule saves to MongoDB instantly. The very next time you run an audio audit, the LLM will automatically grade the conversation against this newly added compliance rule.