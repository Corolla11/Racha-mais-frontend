<div align="center">
  <img src="./frontend/public/logo.png" alt="Logo Racha+" width="112" height="112" />

  <h1>Racha+</h1>

  <p>
    <strong>Gestão colaborativa de despesas, tarefas e rateios em grupo — com Pix (BR Code), comprovantes, notificações, IA e assinatura Pro.</strong>
  </p>

  <p>
    <img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 19" />
    <img src="https://img.shields.io/badge/Vite-8-646CFF?style=flat-square&logo=vite&logoColor=white" alt="Vite" />
    <img src="https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white" alt="Tailwind CSS" />
    <img src="https://img.shields.io/badge/Express-5-000000?style=flat-square&logo=express&logoColor=white" alt="Express 5" />
    <img src="https://img.shields.io/badge/Prisma-7-2D3748?style=flat-square&logo=prisma&logoColor=white" alt="Prisma 7" />
    <img src="https://img.shields.io/badge/PostgreSQL-16-4169E1?style=flat-square&logo=postgresql&logoColor=white" alt="PostgreSQL" />
    <img src="https://img.shields.io/badge/TypeScript-5%2F6-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  </p>
</div>

---

## Sobre o Projeto

O **Racha+** facilita a organização financeira de viagens, churrascos, repúblicas e eventos em grupo. Em um só lugar, os participantes criam grupos, dividem tarefas e despesas (com cotas iguais ou personalizadas), pagam via **Pix com QR Code (BR Code)**, anexam comprovantes e acompanham prazos e confirmações em tempo real.

---

## Funcionalidades

- **Autenticação completa (Better Auth):** cadastro com verificação por OTP via e-mail, login, recuperação/redefinição de senha e desativação segura de conta.
- **Grupos e Papéis (`dono` / `membro`):** criação manual ou assistida por **IA (Google Gemini)**, convites por e-mail com token seguro, promoção de membros e encerramento em modo somente leitura preservando o histórico.
- **Tarefas e Rateio Atômico:** criação e edição de tarefas com sincronização atômica das cotas (`partes`), suporte a valores iguais ou desiguais por participante e validação de soma contra o total.
- **Pix & Comprovantes (S3/R2):** cadastro de chaves Pix (`telefone`, `cpf`, `email`, `aleatoria`), geração de payload/QR Code **BR Code** padrão Banco Central e upload direto de comprovantes e avatares via URL pré-assinada.
- **Fluxo de Pagamento e Contestação:** o devedor informa o pagamento e envia o comprovante; o gestor confirma ou contesta informando o motivo.
- **Notificações in-app:** alertas imediatos para novos membros, tarefas e cobranças, além de lembretes automáticos de prazo próximo (24h) e vencido.
- **Plano Pro (AbacatePay):** upgrade mensal (`R$ 4,90/mês`) ou anual (`R$ 49,90/ano`) com webhooks validados por secret + HMAC-SHA256.
  - **Grátis:** até **2 grupos ativos** e **10 membros por grupo**.
  - **Pro:** até **5 grupos ativos** e **15 membros por grupo** em todos os grupos em que o usuário é `dono`.

---

## Estrutura do Repositório

```text
Racha-mais-frontend/
├── backend/                 # API Express 5 + Prisma 7 + Better Auth + OpenAPI/Scalar
│   ├── prisma/              # Schema PostgreSQL, migrations e seed
│   └── src/
│       ├── api/             # Módulos (assinaturas, chaves-pix, convites, grupos, ia, membros, notificacoes, partes, tarefas, uploads, users)
│       ├── lib/             # Prisma (comTransacao), Better Auth, S3, Resend, OpenAPI
│       └── middlewares/     # requireAuth e errorHandler
├── frontend/                # SPA React 19 + Vite + Tailwind CSS v4 + Playwright E2E
│   ├── e2e/                 # Testes end-to-end (Playwright)
│   ├── public/              # Assets estáticos (logo, favicon)
│   ├── src/                 # Páginas, componentes, auth e helpers
│   └── tests/               # Testes unitários (node --test)
└── vercel.json              # Deploy unificado (API + SPA + Cron) na mesma origem
```

---

## Pré-requisitos

- **Node.js** `>= 20` e **npm**
- **PostgreSQL** (local ou gerenciado, ex.: Neon/Supabase)
- Contas/chaves opcionais conforme os fluxos que desejar testar:
  - **Resend** (e-mails de verificação, senha e convites)
  - **S3 / Cloudflare R2 / MinIO** (upload de comprovantes e avatares)
  - **Google AI Studio** (`GEMINI_API_KEY` para criação de grupos com IA)
  - **AbacatePay** (checkout e webhooks do Plano Pro)

---

## Como Rodar Localmente

### 1. Instalar dependências

```sh
npm --prefix backend install
npm --prefix frontend install
```

### 2. Configurar variáveis de ambiente

Copie os arquivos de exemplo:

```sh
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

Principais variáveis em `backend/.env`:

| Variável | Descrição |
| --- | --- |
| `PORT` | Porta da API (padrão `3000`) |
| `DATABASE_URL` | String de conexão do PostgreSQL |
| `SHADOW_DATABASE_URL` | Banco shadow para `prisma migrate dev` |
| `BETTER_AUTH_SECRET` | Segredo aleatório forte para sessões |
| `BETTER_AUTH_URL` | URL do backend (ex.: `http://localhost:3000`) |
| `BETTER_AUTH_TRUSTED_ORIGINS` | Origens permitidas do frontend (ex.: `http://localhost:5173`) |
| `RESEND_API_KEY` / `RESEND_FROM_EMAIL` | Envio de e-mails transacionais |
| `S3_*` | Bucket S3/R2 (`S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE`) |
| `GEMINI_API_KEY` | Chave da Gemini API para rascunho de grupos |
| `ABACATEPAY_*` | Credenciais, IDs de produto, URLs de retorno e segredos de webhook |
| `CRON_SECRET` | Token `Bearer` para `/internal/cron/lembretes` |

Em `frontend/.env`, deixe `VITE_API_BASE_URL` vazio em desenvolvimento para usar o proxy do Vite (`VITE_BACKEND_PROXY_TARGET=http://localhost:3000`).

### 3. Preparar o banco de dados

```sh
npm --prefix backend run db:generate
npm --prefix backend run db:migrate
npm --prefix backend run db:seed   # opcional: popula dados de demonstração
```

> **Usuários criados pelo seed** (senha padrão `Senha123!`):
> - `ana@racha.test` (Plano **Pro**)
> - `bruno@racha.test` (Plano **Grátis**)
> - `carla@racha.test` (Plano **Grátis**)

### 4. Iniciar backend e frontend

Em dois terminais:

```sh
# Terminal 1 — Backend (http://localhost:3000)
npm --prefix backend run dev

# Terminal 2 — Frontend (http://localhost:5173)
npm --prefix frontend run dev
```

---

## Documentação da API (OpenAPI / Scalar)

Fora de produção (`NODE_ENV !== "production"`), o backend expõe automaticamente:

- **Scalar UI:** `http://localhost:3000/reference`
- **OpenAPI JSON:** `http://localhost:3000/openapi.json`

---

## Testes e Qualidade

### Backend
```sh
npm --prefix backend run build
npm --prefix backend run test:unit
```

### Frontend
```sh
npm --prefix frontend test        # Testes unitários
npm --prefix frontend run lint    # ESLint
npm --prefix frontend run build   # TypeScript + Vite build
npm --prefix frontend run test:e2e # Playwright E2E
```

---

## Deploy na Vercel

O arquivo [vercel.json](./vercel.json) na raiz já configura o deploy unificado na **mesma origem**:
- `backend/src/app.ts` compilado como Serverless Function (`@vercel/node`)
- `frontend/package.json` publicado como build estático (`@vercel/static-build`)
- Roteamento automático diferenciando chamadas de API de navegações HTML do SPA
- Cron diário às 09:00 UTC (`0 9 * * *`) em `/internal/cron/lembretes`

Antes de colocar no ar:
1. Configure as variáveis de ambiente do `backend/.env` no painel da Vercel (use URL com **connection pooler** em `DATABASE_URL` e deixe `VITE_API_BASE_URL` vazio).
2. Rode `npm --prefix backend run db:deploy` apontando para o banco de produção.
3. Libere `PUT` e `GET` no CORS do bucket S3/R2 para o domínio do deploy.
4. Cadastre o webhook `https://<seu-dominio>/webhooks/abacatepay?webhookSecret=<ABACATEPAY_WEBHOOK_SECRET>` no painel da AbacatePay.
