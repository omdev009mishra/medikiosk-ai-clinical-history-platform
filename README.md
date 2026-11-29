# 🏥 MediKiosk – Smart OPD & Digital Healthcare Management System

### Making OPD faster, smarter, and more accessible for everyone.

**MediKiosk** is a smart digital healthcare platform designed to transform the traditional Outpatient Department (OPD) experience in hospitals and clinics.

In many hospitals, patients spend a significant amount of time standing in registration queues, waiting for appointments, managing paperwork, and navigating the OPD process. Doctors, on the other hand, spend valuable time handling administrative tasks, organizing patient information, and managing patient queues instead of focusing entirely on patient care.

MediKiosk aims to solve these challenges by digitizing and streamlining the OPD workflow, making healthcare visits more organized, efficient, and time-saving for both patients and doctors.

Our goal is simple:

**Less waiting for patients. Less administrative work for doctors. More time for healthcare.**

---

## 🎯 The Problem We're Solving

Traditional OPD systems often face several challenges:

- Long queues for patient registration.
- Time wasted waiting for doctor consultations.
- Manual paperwork and repetitive data entry.
- Difficulty managing patient appointments and queues.
- Inefficient communication between patients and healthcare staff.
- Doctors spending valuable consultation time on administrative processes.
- Poor visibility into patient flow and OPD operations.

These problems affect both the patient experience and the overall efficiency of healthcare facilities.

## 💡 Our Solution – MediKiosk

MediKiosk provides a digital-first approach to OPD management by simplifying the patient journey and supporting healthcare professionals with a more organized workflow.

The platform aims to make the entire OPD process smoother, from patient registration to consultation.

### How MediKiosk Helps

**1. Faster Patient Registration**

Digitize patient registration and reduce repetitive paperwork, helping patients complete the initial OPD process more efficiently.

**2. Better OPD Queue Management**

Organize patient queues and improve visibility into consultation status, helping reduce unnecessary waiting and confusion.

**3. Efficient Doctor Workflow**

Help doctors access organized patient information and manage their OPD workflow, reducing administrative overhead.

**4. Improved Patient Experience**

Make healthcare visits simpler, more transparent, and easier to navigate.

**5. Time-Saving Healthcare Operations**

Reduce avoidable delays and administrative friction so patients and doctors can spend more time on what matters: healthcare.

---

## ✨ Key Features

- 🏥 **Digital OPD Management:** A streamlined approach to managing outpatient department workflows.
- 👤 **Patient Registration:** Simplified digital patient onboarding.
- 🎫 **Queue Management:** Organized patient flow and consultation queues.
- 🩺 **Doctor Workflow Support:** Better organization of patient interactions and consultation information.
- 🤖 **AI-Powered Capabilities:** Integration with Google's Gemini API for intelligent application functionality.
- 📋 **Structured Patient Interactions:** Digital interview and information collection workflows.
- 📱 **Responsive Interface:** Designed for accessibility across desktop, tablet, and mobile devices.
- ☁️ **Cloud-Ready Architecture:** Infrastructure designed to support scalable deployment.

---

## 🔄 How MediKiosk Works

The envisioned patient journey:

```text
       PATIENT ARRIVES AT HOSPITAL
                  |
                  v
         DIGITAL REGISTRATION
                  |
                  v
         PATIENT OPD ENTRY
                  |
                  v
         QUEUE / TOKEN MANAGEMENT
                  |
                  v
          DOCTOR CONSULTATION
                  |
                  v
       ORGANIZED PATIENT INFORMATION
                  |
                  v
         COMPLETION OF OPD VISIT
```

The objective is to make every step more organized and reduce unnecessary delays.

---

## ❤️ Who Benefits from MediKiosk?

| Stakeholder | Benefits |
|---|---|
| Patients | Less registration hassle and a more organized OPD experience |
| Doctors | Reduced administrative burden and better-organized patient workflows |
| Hospitals | Improved OPD coordination and patient flow |
| Reception Staff | Simplified registration and queue management |
| Healthcare Administrators | Better operational visibility and workflow organization |

## 🛠️ Technology Stack

MediKiosk leverages modern web technologies and cloud infrastructure.

| Technology | Purpose |
|---|---|
| Web Frontend | Patient and healthcare staff interface |
| Google Gemini API | AI-powered capabilities |
| Google Cloud Platform | Cloud infrastructure |
| Google Cloud Run | Containerized application hosting |
| Vercel | Web application deployment |
| Git & GitHub | Version control and collaboration |

*Refer to the actual project configuration for the complete framework, backend, and database details.*

---

## 🏗️ System Architecture

```text
          PATIENT / DOCTOR / STAFF
                    |
                    v
              MEDIKIOSK UI
                    |
                    v
            APPLICATION LAYER
                    |
          +---------+---------+
          |                   |
          v                   v
     OPD WORKFLOWS       AI SERVICES
          |              Gemini API
          v
     PATIENT SERVICES
          |
          v
     CLOUD INFRASTRUCTURE
          |
          v
       DEPLOYMENT
     Vercel / GCP
```

---

## 🚀 Getting Started

### Quick Start with Docker (Recommended for Evaluators)

Run the full MediKiosk hospital intake stack locally using Docker Compose. **No paid API keys or cloud credentials required.**

```bash
# 1. Clone the repository
git clone https://github.com/omdev009mishra/medikiosk-ai-clinical-history-platform.git
cd medikiosk-ai-clinical-history-platform

# 2. Launch with local hospital services (PostgreSQL + Faster-Whisper + PaddleOCR)
docker compose --profile hospital up --build
```

Once started, open **[http://localhost:3000](http://localhost:3000)** in your browser:
- **Patient Kiosk:** Select language (Hindi, English, Hinglish) and proceed with intake.
- **Doctor Workstation:** Navigate to the Doctor tab or use Staff ID `DOC_AIIMS_001`.
- **Zero-Key Offline Support:** Speech recognition and speech synthesis use local microservices or browser-native Web Speech API.

---

### Alternative: Local Node.js Development

### Prerequisites

- Node.js
- npm or yarn
- Git
- Google Gemini API key (optional, for Gemini Live full-duplex voice)

### Installation

**1. Clone the repository**

```bash
git clone https://github.com/omdev009mishra/medikiosk-ai-clinical-history-platform.git
```

**2. Navigate to the project**

```bash
cd medikiosk-ai-clinical-history-platform
```

**3. Install dependencies**

```bash
npm install
```

**4. Configure environment variables**

Create a `.env` file from the example template:

```bash
cp .env.example .env
```

**5. Run the application**

```bash
npm run dev
```

Open the local development URL displayed in your terminal (default: `http://localhost:3000`).

*Commands may vary depending on the actual project configuration.*

---

## ☁️ Deployment

MediKiosk uses a cloud-oriented deployment approach.

- GitHub for source code management.
- Vercel for web application hosting.
- Google Cloud Platform for cloud infrastructure.
- Google Cloud Run for containerized services, where configured.

---

## 🔐 Security & Privacy

Healthcare data requires responsible handling.

MediKiosk aims to follow security-first development practices:

- Secure handling of patient information.
- Protection of API keys and credentials.
- Secure communication through HTTPS.
- Appropriate access control for different user roles.
- Responsible AI integration.
- Compliance with applicable healthcare data protection requirements.

Patient data security and privacy are important considerations throughout development.

---

## 🗺️ Future Roadmap

Our vision is to develop MediKiosk into a comprehensive digital OPD ecosystem.

- [ ] Smart digital patient registration.
- [ ] Automated OPD token generation.
- [ ] Real-time patient queue tracking.
- [ ] Doctor availability and appointment management.
- [ ] Digital patient history and records.
- [ ] AI-assisted patient information collection.
- [ ] OPD analytics and hospital dashboards.
- [ ] Multilingual patient support.
- [ ] Hospital and clinic integrations.
- [ ] Enhanced patient-doctor communication.

---

## 🌍 Our Vision

We believe visiting a hospital should be about getting healthcare, not spending hours navigating queues and paperwork.

MediKiosk is built around the idea that technology can make healthcare operations more efficient while improving the experience of both patients and doctors.

By simplifying OPD management, reducing administrative friction, and making patient workflows more organized, we aim to contribute towards a smarter and more accessible healthcare ecosystem.

### **MediKiosk – Saving Time. Simplifying OPD. Improving Healthcare.**

Built with ❤️ for a better healthcare experience.
