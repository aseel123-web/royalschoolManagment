# 🏫 Royal School Management System
### Integrated School Administration & Educational Management Platform

A comprehensive Arabic RTL web application developed to modernize school administration and streamline educational operations.

The **Royal School Management System** brings together student affairs, admissions, staff management, academic operations, attendance, financial management, and reporting within a unified digital platform.

Built using **React, Express.js, Supabase Auth, and PostgreSQL**, the system is designed around the actual operational needs of an educational institution and is currently being used by a real school to support its administrative and educational activities.

---

## 🌐 Project Overview

Managing a school involves multiple interconnected processes, from student enrollment and teacher management to attendance tracking, financial records, and administrative reporting.

This platform aims to centralize these operations into one integrated system, reducing manual administrative work and improving data organization, accessibility, and operational efficiency.

### 🎯 Main Objectives

- Digitize school administrative workflows.
- Centralize student and staff information.
- Organize academic and educational operations.
- Improve attendance and financial tracking.
- Simplify administrative reporting.
- Provide a unified Arabic RTL user experience.

---

## ✨ Core Modules & Features

### 👨‍🎓 1. Student Affairs & Admissions
- Student information management.
- Student registration and admission workflows.
- Organized student records.
- Student data import and management.
- Structured student directory.

### 👩‍🏫 2. Staff & Teacher Management
- Teacher and employee records.
- Teacher account and relationship management.
- Role-based access permissions.
- Teacher data import workflows.
- Structured staff administration.

### 📚 3. Academic Management
- Academic structure and class management.
- Grade and class organization.
- Academic relationships and assignments.
- School-related educational operations.
- Controlled access to academic records.

### 🕒 4. Attendance Management
- Centralized attendance-related records.
- Organized student and staff information.
- Integration with school administrative workflows.

### 💰 5. Financial Management
- Monthly student financial records.
- Organized financial data management.
- Financial data import using Excel templates.
- Flexible currency handling without assuming a fixed currency.

### 📊 6. Reports & Administration
- Centralized school information.
- Organized administrative records.
- Data management and reporting workflows.
- Structured access based on user roles.

### 💾 7. Backup & Restore
- Direct ZIP backup downloads for the administrator.
- Optional backup encryption.
- Documented restoration procedures.
- Backup and recovery without requiring Google OAuth.
- Separate guidance for safe restoration testing.

---

## 🛠️ Technology Stack

| Technology | Purpose |
|---|---|
| React | Frontend Development |
| Express.js | Backend Server |
| Supabase Auth | Authentication |
| PostgreSQL | Database Management |
| Supabase RPC | Database Operations |
| JavaScript | Application Logic |
| HTML5 | Application Structure |
| CSS3 | Interface Styling |
| pnpm | Package Management |
| Excel Templates | Data Import |
| ZIP | Backup & Restore |

**Database Architecture:** Supabase Auth and PostgreSQL are the actual authentication and data infrastructure. The MySQL database provided by the platform template is not used as the school's data source.

---

## 🏗️ System Architecture

The application uses a React frontend and Express backend integrated with Supabase services.

```text
             School Users
                  |
             React Frontend
                  |
             Express Server
                  |
          Supabase Integration
                  |
        +---------+----------+
        |                    |
   Supabase Auth         PostgreSQL
        |                    |
 Authentication       School Database
        |                    |
        +---------+----------+
                  |
       Administrative Modules
                  |
    Students | Staff | Finance
    Academic | Attendance | Reports
```

---

## 🔐 Security & Data Management

Security and data integrity are important parts of the system architecture.

- Supabase-based authentication.
- Role-based access control.
- Database-level permissions and policies.
- Protected server-side operations.
- Restricted access to sensitive credentials.
- Server-only service role credentials.
- Structured SQL migrations.
- Safe handling of existing school records.
- Backup and restoration procedures.

**Important:** `SUPABASE_SERVICE_ROLE_KEY` and `SUPABASE_DB_URL` are server-side secrets and must never be exposed in browser code or committed to the repository.

---

## 📁 Project Documentation

The repository includes technical documentation and implementation guides:

| Document | Description |
|---|---|
| [Implementation Plan](plan.md) | Project implementation roadmap |
| [TODO & Acceptance Criteria](TODO.md) | Development status and remaining requirements |
| [Supabase Setup Guide](docs/SUPABASE_SETUP_AR.md) | Arabic setup and database connection guide |
| [Backup & Restore Guide](docs/SCHOOL_BACKUP_RESTORE_AR.md) | ZIP backup and recovery instructions |
| [Teacher Management Guide](docs/TEACHER_MANAGEMENT_AR.md) | Teacher management, permissions, and migration |
| [Environment Example](.env.example) | Required environment variable names |

### Database Schema & Migrations

The repository includes versioned SQL files for database initialization and updates:

- `supabase/001_schema.sql` — Initial database schema for new projects.
- `supabase/migrations/002_school_core.sql` — Core academic operations, relationships, permissions, and financial functions.
- `supabase/migrations/005_google_drive_backup.sql` — Historical migration retained for compatibility with previously configured databases.
- `supabase/migrations/006_period_classes_safety.sql` — Period and class management safety improvements.
- `supabase/migrations/007_viewer_students_staff_only.sql` — Restricts viewer access to student and staff data.
- `supabase/migrations/008_teacher_management.sql` — Teacher management fields, relationships, and import functions.

**Migration Note:** Migration order and existing database state must be reviewed before applying updates. Migration 008 requires the previous migrations and should first be tested in a staging environment.

---

## ⚙️ Local Development Setup

### Prerequisites

- Node.js
- pnpm
- A Supabase project
- Configured environment variables

### 1. Clone the Repository

```bash
git clone https://github.com/aseel123-web/royalschoolManagment.git

cd royalschoolManagment
```

### 2. Install Dependencies

```bash
pnpm install
```

### 3. Configure Environment Variables

Copy `.env.example` to `.env` and configure the required Supabase credentials locally.

The application uses:

- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY` (server-side only)
- `SUPABASE_DB_URL` (server-side only)

Never commit the `.env` file or share production credentials.

### 4. Start Development Server

```bash
pnpm dev
```

---

## 🧪 Testing & Quality Checks

Run the following commands:

```bash
pnpm check
pnpm test
pnpm build
```

The automated tests cover application logic, import workflows, and server operations using temporary test data.

They do not write test records into the production Supabase database.

---

## 💾 Backup & Recovery

Data protection is an important part of the system.

The application supports:

- ZIP backup downloads for the administrator.
- Optional backup encryption.
- Documented recovery procedures.
- Independent restoration testing.

For safety, restoration should first be tested using a separate Supabase test project rather than the school's live database.

---

## 🚀 Project Status

**Deployment & Usage:** Currently operational and used by a real school.

The application has an available preview, prepared build files, database migration scripts, and supporting documentation.

Database schemas, RPC functions, batch operations, and permissions have been tested against an isolated temporary PostgreSQL environment.

**Production Integration Status:** The database migrations have not yet been applied to the school's production database, and production authentication, CRUD operations, and RLS policies have not yet been fully verified.

Refer to [TODO.md](TODO.md) for the remaining implementation and verification requirements.

---

## 🌍 Real-World Educational Impact

This project supports the digital transformation of school administration by bringing essential educational and operational processes into one integrated platform.

It is designed to help school teams:

- Organize student and staff information.
- Improve administrative coordination.
- Streamline student admission processes.
- Manage academic and financial records.
- Support more structured school operations.
- Improve data accessibility and organization.

**Built to address real educational needs through practical technology.**

---

## 👩‍💻 Development & Collaboration

This project represents the application of modern web technologies to real-world educational administration.

It combines frontend development, backend engineering, database architecture, authentication, data management, and administrative workflow design.

For technical discussions, collaboration, or further information, feel free to connect through GitHub.

---

**Royal School Management System**

*Transforming School Administration Through Technology.* 🎓
