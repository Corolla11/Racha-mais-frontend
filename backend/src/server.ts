import "dotenv/config";
import app from "./app.js";
import { iniciarAgendadorDeNotificacoes } from "./api/notificacoes/notificacao.service.js";
import { tarefaService } from "./api/tarefas/tarefa.service.js";

const PORT = Number(process.env.PORT) || 3000;

app.listen(PORT, () => {
  console.log(`Servidor rodando na porta ${PORT}`);
  if (process.env.ENABLE_NOTIFICACAO_JOB !== "false") {
    iniciarAgendadorDeNotificacoes(undefined, () =>
      tarefaService.gerarTarefasRecorrentes(),
    );
  }
});
