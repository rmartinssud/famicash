import express, { type Request, type Response, type NextFunction } from "express";
import helmet from "helmet";
import cors from "cors";
import rateLimit from "express-rate-limit";
import { toNodeHandler } from "better-auth/node";
import { auth } from "./lib/auth.js";
import { env, googleEnabled, authRateLimit } from "./env.js";
import { meRouter } from "./routes/me.js";
import { accountsRouter } from "./routes/accounts.js";
import { categoriesRouter } from "./routes/categories.js";
import { transactionsRouter } from "./routes/transactions.js";
import { summaryRouter } from "./routes/summary.js";
import { cardsRouter } from "./routes/cards.js";
import { cardExpensesRouter } from "./routes/cardExpenses.js";
import { budgetsRouter } from "./routes/budgets.js";
import { goalsRouter } from "./routes/goals.js";
import { purchaseProjectsRouter } from "./routes/purchaseProjects.js";
import { periodPlansRouter } from "./routes/periodPlans.js";
import { groceryListsRouter, groceryPhotoRouter, groceryReceiptRouter } from "./routes/groceryLists.js";
import { debtsRouter } from "./routes/debts.js";
import { tagsRouter } from "./routes/tags.js";
import { uploadRouter, attachmentsRouter } from "./routes/attachments.js";
import { statsRouter, savingsRouter } from "./routes/stats.js";
import { reportsRouter } from "./routes/reports.js";
import { calendarRouter } from "./routes/calendar.js";
import { householdsRouter, familyRouter, invitesRouter } from "./routes/familia.js";
import { whatsappRouter, whatsappWebhookRouter } from "./routes/whatsapp.js";
import { educacaoRouter } from "./routes/educacao.js";
import { adminEducacaoRouter } from "./routes/adminEducacao.js";
import { seoRouter } from "./routes/seo.js";
import { planoRouter, adminCuponsRouter } from "./routes/planos.js";
import { statementChecksRouter, statementUploadRouter } from "./routes/statementChecks.js";
import { LimiteDoPlano } from "./services/planos.js";

export function createApp() {
  const app = express();

  app.set("trust proxy", 1); // atrás do Vite/nginx, pega o IP real
  app.use(helmet());

  // Só o nosso frontend pode chamar a API com cookies
  app.use(cors({ origin: env.FRONTEND_URL, credentials: true }));

  // Dados financeiros nunca ficam em cache (navegador ou proxy): depois de salvar,
  // a tela sempre busca a versão nova. Sitemap/robots/SEO podem ser guardados.
  app.use("/api", (req, res, next) => {
    if (!req.path.startsWith("/seo")) res.set("Cache-Control", "no-store");
    next();
  });

  // Limita tentativas nas rotas de login para evitar ataques de força bruta
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: authRateLimit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    // Consultar a sessão não conta no limite
    skip: (req) => req.method === "GET" && req.path.startsWith("/get-session"),
    message: { error: "Muitas tentativas. Aguarde alguns minutos e tente de novo." },
  });

  // Rotas do Better Auth (/api/auth/...). Vêm ANTES do express.json()
  app.all("/api/auth/*splat", authLimiter, toNodeHandler(auth));

  // Upload de anexo: corpo cru (até 15 MB; grava no máximo 3 MB), antes do express.json()
  app.use("/api/transactions/:id/attachments", uploadRouter);

  // Webhook do WhatsApp (Meta): corpo cru para conferir a assinatura, antes do express.json()
  app.use("/api/whatsapp/webhook", whatsappWebhookRouter);

  // Painel da Educação financeira: capas e materiais (até 20 MB) chegam com o corpo cru,
  // e o texto dos artigos pode passar de 100 KB (o router tem o próprio express.json)
  app.use("/api/admin/educacao", adminEducacaoRouter);

  // Compras de mercado: foto da etiqueta no corpo cru (lida pela IA e descartada), antes do express.json()
  app.use("/api/grocery-lists/read-photo", groceryPhotoRouter);
  app.use("/api/grocery-lists/:id/receipt-check", groceryReceiptRouter);

  // Conferir extrato: PDF/fotos (até 20 MB) lidos pela IA e descartados, antes do express.json()
  app.use("/api/statement-checks", statementUploadRouter);

  app.use(express.json({ limit: "100kb" }));

  // Informa ao frontend quais opções de login estão ligadas
  app.get("/api/config", (_req, res) => {
    res.json({ google: googleEnabled });
  });

  app.get("/api/health", (_req, res) => res.json({ ok: true }));

  app.use("/api/me", meRouter);
  app.use("/api/accounts", accountsRouter);
  app.use("/api/categories", categoriesRouter);
  app.use("/api/transactions", transactionsRouter);
  app.use("/api/summary", summaryRouter);
  app.use("/api/cards", cardsRouter);
  app.use("/api/card-expenses", cardExpensesRouter);
  app.use("/api/budgets", budgetsRouter);
  app.use("/api/goals", goalsRouter);
  app.use("/api/purchase-projects", purchaseProjectsRouter);
  app.use("/api/period-plans", periodPlansRouter);
  app.use("/api/grocery-lists", groceryListsRouter);
  app.use("/api/statement-checks", statementChecksRouter);
  app.use("/api/debts", debtsRouter);
  app.use("/api/tags", tagsRouter);
  app.use("/api/attachments", attachmentsRouter);
  app.use("/api/stats", statsRouter);
  app.use("/api/savings", savingsRouter);
  app.use("/api/reports", reportsRouter);
  app.use("/api/calendar", calendarRouter);
  app.use("/api/households", householdsRouter);
  app.use("/api/family", familyRouter);
  app.use("/api/invites", invitesRouter);
  app.use("/api/whatsapp", whatsappRouter);
  app.use("/api/educacao", educacaoRouter);
  app.use("/api/seo", seoRouter);
  app.use("/api/plano", planoRouter);
  app.use("/api/admin/cupons", adminCuponsRouter);

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Rota não encontrada." });
  });

  // Erros inesperados: registra no console e responde sem detalhes
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    // Limite do plano (contas, cartões, pessoas...): mensagem clara com a dica de upgrade
    if (err instanceof LimiteDoPlano) return res.status(err.status).json({ error: err.message, code: err.code, upgrade: true });
    console.error(err);
    res.status(500).json({ error: "Erro interno. Tente novamente." });
  });

  return app;
}
