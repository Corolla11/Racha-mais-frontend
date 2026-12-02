const jsonBody = (properties: Record<string, unknown>, required?: string[]) => ({
  required: true,
  content: {
    "application/json": {
      schema: {
        type: "object",
        ...(required ? { required } : {}),
        properties,
      },
    },
  },
});

const paramId = (name: string, description: string) => ({
  name,
  in: "path",
  required: true,
  description,
  schema: { type: "string" },
});

const resOk = (description = "Sucesso") => ({ "200": { description } });
const resCreated = (description = "Criado") => ({ "201": { description } });
const resNoContent = (description = "Sem conteúdo") => ({ "204": { description } });
const resConflict = (description: string) => ({ "409": { description } });
const RECORRENCIA_TAREFA_ENUM = ["nenhuma", "semanal", "mensal"] as const;

const STATUS_ANDAMENTO_ENUM = [
  "AGENDADA",
  "EM_ANDAMENTO",
  "FINALIZADA",
  "ATRASADA",
  "CANCELADA",
] as const;

const TIPO_TAREFA_ENUM = [
  "comum",
  "contribuinte",
  "meta",
  "recorrente",
] as const;

const TIPO_CHAVE_ENUM = ["telefone", "cpf", "email", "aleatoria"] as const;

const VALOR_PARTE_SCHEMA = {
  oneOf: [
    { type: "string", example: "50.00" },
    { type: "number", example: 50 },
  ],
};

const PARTES_SYNC_SCHEMA = {
  type: "array",
  items: {
    type: "object",
    required: ["idUser", "valor"],
    properties: {
      idUser: { type: "string" },
      valor: { type: "string", example: "50.00" },
      descricao: { type: "string" },
    },
  },
};

export const openApiSpec = {
  openapi: "3.1.0",
  info: {
    title: "Racha+ API",
    version: "1.0.0",
    description: "Documentação das rotas da aplicação Racha+.",
  },
  paths: {
    "/health": {
      get: { tags: ["Health"], summary: "Verificar status da API", responses: resOk() },
    },
    "/users/me": {
      get: { tags: ["Usuários"], summary: "Obter perfil autenticado", responses: resOk() },
      patch: {
        tags: ["Usuários"],
        summary: "Atualizar perfil autenticado",
        requestBody: jsonBody({
          name: { type: "string" },
          bio: { type: "string" },
          cidade: { type: "string" },
          telefone: { type: "string" },
          image: { type: ["string", "null"], example: "avatares/user-id/uuid.webp" },
        }),
        responses: resOk(),
      },
      delete: {
        tags: ["Usuários"],
        summary: "Desativar própria conta",
        responses: {
          ...resNoContent(),
          ...resConflict("Assinatura Pro ativa/pendente ou único dono ativo de grupo aberto"),
        },
      },
    },
    "/users/{id}": {
      get: {
        tags: ["Usuários"],
        summary: "Obter usuário por ID (co-membro)",
        parameters: [paramId("id", "ID do usuário")],
        responses: resOk(),
      },
    },
    "/users/{id}/avatar": {
      get: {
        tags: ["Usuários"],
        summary: "Gerar URL assinada de leitura do avatar",
        parameters: [paramId("id", "ID do usuário")],
        responses: resOk(),
      },
    },
    "/uploads/presign": {
      post: {
        tags: ["Uploads"],
        summary: "Gerar URL pré-assinada S3 (PUT) para comprovante ou avatar",
        requestBody: jsonBody(
          {
            tipo: { type: "string", enum: ["comprovante", "avatar"] },
            idParte: { type: "string" },
            contentType: { type: "string", example: "image/jpeg" },
            sizeBytes: { type: "integer", example: 102400 },
          },
          ["tipo", "contentType", "sizeBytes"],
        ),
        responses: {
          ...resOk(),
          "400": { description: "Tipo MIME, tamanho (> 5 MB) ou idParte inválido" },
          "403": { description: "Sem permissão para enviar comprovante desta parte" },
          "503": { description: "Armazenamento S3 não configurado" },
        },
      },
    },
    "/grupos": {
      get: { tags: ["Grupos"], summary: "Listar grupos do usuário", responses: resOk() },
      post: {
        tags: ["Grupos"],
        summary: "Criar grupo",
        requestBody: jsonBody(
          { nome: { type: "string" }, descricao: { type: "string" } },
          ["nome"],
        ),
        responses: {
          ...resCreated(),
          ...resConflict("Limite de grupos ativos atingido (2 Grátis / 5 Pro)"),
        },
      },
    },
    "/grupos/{id}": {
      get: {
        tags: ["Grupos"],
        summary: "Obter detalhes do grupo",
        parameters: [paramId("id", "ID do grupo")],
        responses: resOk(),
      },
      patch: {
        tags: ["Grupos"],
        summary: "Atualizar grupo",
        parameters: [paramId("id", "ID do grupo")],
        requestBody: jsonBody({ nome: { type: "string" }, descricao: { type: "string" } }),
        responses: resOk(),
      },
      delete: {
        tags: ["Grupos"],
        summary: "Excluir grupo",
        parameters: [paramId("id", "ID do grupo")],
        responses: {
          ...resNoContent(),
          ...resConflict("Grupo possui cobranças/partes vinculadas"),
        },
      },
    },
    "/grupos/{id}/encerrar": {
      post: {
        tags: ["Grupos"],
        summary: "Encerrar grupo (somente leitura)",
        parameters: [paramId("id", "ID do grupo")],
        responses: {
          ...resOk(),
          ...resConflict("Existem tarefas abertas ou partes pendentes"),
        },
      },
    },
    "/grupos/{idGrupo}/membros": {
      get: {
        tags: ["Membros"],
        summary: "Listar membros do grupo",
        parameters: [paramId("idGrupo", "ID do grupo")],
        responses: resOk(),
      },
      post: {
        tags: ["Membros"],
        summary: "Adicionar membro por idUser ou email",
        parameters: [paramId("idGrupo", "ID do grupo")],
        requestBody: jsonBody({ idUser: { type: "string" }, email: { type: "string" } }),
        responses: {
          ...resCreated(),
          ...resConflict("Limite de membros atingido (10 Grátis / 15 Pro), já é membro, conta desativada ou grupo encerrado"),
        },
      },
    },
    "/grupos/{idGrupo}/membros/{idUser}": {
      patch: {
        tags: ["Membros"],
        summary: "Alterar função do membro (dono/membro)",
        parameters: [paramId("idGrupo", "ID do grupo"), paramId("idUser", "ID do usuário")],
        requestBody: jsonBody({ funcao: { type: "string", enum: ["dono", "membro"] } }, ["funcao"]),
        responses: resOk(),
      },
      delete: {
        tags: ["Membros"],
        summary: "Remover membro ou sair do grupo",
        parameters: [paramId("idGrupo", "ID do grupo"), paramId("idUser", "ID do usuário")],
        responses: {
          ...resNoContent(),
          ...resConflict("Único dono ativo do grupo ou membro possui tarefas/partes vinculadas"),
        },
      },
    },
    "/grupos/{idGrupo}/convites": {
      get: {
        tags: ["Convites"],
        summary: "Listar convites pendentes do grupo",
        parameters: [paramId("idGrupo", "ID do grupo")],
        responses: resOk(),
      },
      post: {
        tags: ["Convites"],
        summary: "Enviar convite por e-mail",
        parameters: [paramId("idGrupo", "ID do grupo")],
        requestBody: jsonBody({ email: { type: "string", format: "email" } }, ["email"]),
        responses: resCreated(),
      },
    },
    "/grupos/{idGrupo}/convites/{idConvite}": {
      delete: {
        tags: ["Convites"],
        summary: "Cancelar convite pendente",
        parameters: [paramId("idGrupo", "ID do grupo"), paramId("idConvite", "ID do convite")],
        responses: resNoContent(),
      },
    },
    "/convites/{token}": {
      get: {
        tags: ["Convites"],
        summary: "Consultar convite público por token",
        parameters: [paramId("token", "Token do convite")],
        responses: resOk(),
      },
    },
    "/convites/{token}/aceitar": {
      post: {
        tags: ["Convites"],
        summary: "Aceitar convite de grupo",
        parameters: [paramId("token", "Token do convite")],
        responses: resOk(),
      },
    },
    "/tarefas": {
      get: {
        tags: ["Tarefas"],
        summary: "Listar tarefas (filtros opcionais: idGrupo, tipoTarefa, statusAndamento)",
        parameters: [
          { name: "idGrupo", in: "query", schema: { type: "string" } },
          { name: "tipoTarefa", in: "query", schema: { type: "string", enum: TIPO_TAREFA_ENUM } },
          { name: "statusAndamento", in: "query", schema: { type: "string", enum: STATUS_ANDAMENTO_ENUM } },
        ],
        responses: resOk(),
      },
      post: {
        tags: ["Tarefas"],
        summary: "Criar tarefa (com criação atômica opcional de partes)",
        requestBody: jsonBody(
          {
            idGrupo: { type: "string" },
            nome: { type: "string" },
            descricao: { type: "string" },
            valorTotal: { type: "number" },
            dataInicio: { type: "string", format: "date-time" },
            dataFinal: { type: "string", format: "date-time" },
            tipoTarefa: { type: "string", enum: TIPO_TAREFA_ENUM },
            statusAndamento: { type: "string", enum: STATUS_ANDAMENTO_ENUM },
            recorrencia: { type: "string", enum: RECORRENCIA_TAREFA_ENUM },
            partes: PARTES_SYNC_SCHEMA,
          },
          ["idGrupo", "nome", "dataInicio", "dataFinal", "tipoTarefa"],
        ),
        responses: {
          ...resCreated(),
          ...resConflict("Soma das partes ultrapassa valorTotal ou grupo encerrado"),
        },
      },
    },
    "/tarefas/{id}": {
      get: {
        tags: ["Tarefas"],
        summary: "Obter tarefa por ID",
        parameters: [paramId("id", "ID da tarefa")],
        responses: resOk(),
      },
      patch: {
        tags: ["Tarefas"],
        summary: "Atualizar tarefa (com sync atômico opcional de partes)",
        parameters: [paramId("id", "ID da tarefa")],
        requestBody: jsonBody({
          nome: { type: "string" },
          descricao: { type: "string" },
          valorTotal: { type: "number" },
          dataInicio: { type: "string", format: "date-time" },
          dataFinal: { type: "string", format: "date-time" },
          tipoTarefa: { type: "string", enum: TIPO_TAREFA_ENUM },
          statusAndamento: { type: "string", enum: STATUS_ANDAMENTO_ENUM },
          recorrencia: { type: "string", enum: RECORRENCIA_TAREFA_ENUM },
          partes: PARTES_SYNC_SCHEMA,
        }),
        responses: {
          ...resOk(),
          ...resConflict("Soma das partes > valorTotal ou tentativa de editar valor/remover parte que não está AGENDADA"),
        },
      },
      delete: {
        tags: ["Tarefas"],
        summary: "Excluir tarefa",
        parameters: [paramId("id", "ID da tarefa")],
        responses: {
          ...resNoContent(),
          ...resConflict("Tarefa possui partes em EM_ANDAMENTO/FINALIZADA ou grupo encerrado"),
        },
      },
    },
    "/tarefas/{idTarefa}/partes": {
      get: {
        tags: ["Partes"],
        summary: "Listar partes de uma tarefa",
        parameters: [paramId("idTarefa", "ID da tarefa")],
        responses: resOk(),
      },
      post: {
        tags: ["Partes"],
        summary: "Criar parte/cota na tarefa",
        parameters: [paramId("idTarefa", "ID da tarefa")],
        requestBody: jsonBody(
          { idUser: { type: "string" }, descricao: { type: "string" }, valor: VALOR_PARTE_SCHEMA },
          ["idUser", "valor"],
        ),
        responses: {
          ...resCreated(),
          ...resConflict("Soma das partes > valorTotal, parte duplicada ou grupo encerrado"),
        },
      },
    },
    "/partes/{id}": {
      get: {
        tags: ["Partes"],
        summary: "Obter parte por ID",
        parameters: [paramId("id", "ID da parte")],
        responses: resOk(),
      },
      patch: {
        tags: ["Partes"],
        summary: "Atualizar parte (devedor só informa EM_ANDAMENTO/comprovante; gestor confirma, contesta ou edita parte AGENDADA)",
        parameters: [paramId("id", "ID da parte")],
        requestBody: jsonBody({
          descricao: { type: "string" },
          valor: VALOR_PARTE_SCHEMA,
          status: { type: "string", enum: STATUS_ANDAMENTO_ENUM },
          comprovanteKey: { type: ["string", "null"] },
          comprovanteNome: { type: ["string", "null"] },
          motivoContestacao: { type: ["string", "null"] },
        }),
        responses: {
          ...resOk(),
          "403": { description: "Devedor tentando definir status diferente de EM_ANDAMENTO ou editar valor/contestação" },
          ...resConflict("Parte já FINALIZADA/CANCELADA para o devedor ou alteração de valor fora de AGENDADA"),
        },
      },
      delete: {
        tags: ["Partes"],
        summary: "Excluir parte",
        parameters: [paramId("id", "ID da parte")],
        responses: {
          ...resNoContent(),
          ...resConflict("Parte não está AGENDADA ou grupo encerrado"),
        },
      },
    },
    "/partes/{id}/comprovante": {
      get: {
        tags: ["Partes"],
        summary: "Gerar URL assinada de leitura do comprovante da parte",
        parameters: [paramId("id", "ID da parte")],
        responses: resOk(),
      },
    },
    "/chaves-pix": {
      get: {
        tags: ["Chaves Pix"],
        summary: "Listar chaves Pix visíveis",
        parameters: [
          { name: "idUser", in: "query", schema: { type: "string" } },
          { name: "tipoChave", in: "query", schema: { type: "string", enum: TIPO_CHAVE_ENUM } },
        ],
        responses: resOk(),
      },
      post: {
        tags: ["Chaves Pix"],
        summary: "Cadastrar chave Pix",
        requestBody: jsonBody(
          {
            tipoChave: { type: "string", enum: TIPO_CHAVE_ENUM },
            chave: { type: "string" },
          },
          ["tipoChave", "chave"],
        ),
        responses: resCreated(),
      },
    },
    "/chaves-pix/{id}": {
      get: {
        tags: ["Chaves Pix"],
        summary: "Obter chave Pix por ID",
        parameters: [paramId("id", "ID da chave Pix")],
        responses: resOk(),
      },
      patch: {
        tags: ["Chaves Pix"],
        summary: "Atualizar chave Pix",
        parameters: [paramId("id", "ID da chave Pix")],
        requestBody: jsonBody({ tipoChave: { type: "string", enum: TIPO_CHAVE_ENUM }, chave: { type: "string" } }),
        responses: resOk(),
      },
      delete: {
        tags: ["Chaves Pix"],
        summary: "Excluir chave Pix",
        parameters: [paramId("id", "ID da chave Pix")],
        responses: resNoContent(),
      },
    },
    "/notificacoes": {
      get: {
        tags: ["Notificações"],
        summary: "Listar notificações do usuário",
        parameters: [
          { name: "naoLidas", in: "query", schema: { type: "string", enum: ["true", "false"] } },
          { name: "pagina", in: "query", schema: { type: "integer", minimum: 1, default: 1 } },
          { name: "limite", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 20 } },
        ],
        responses: resOk(),
      },
    },
    "/notificacoes/preferencias": {
      put: {
        tags: ["Notificações"],
        summary: "Atualizar preferências de notificação",
        requestBody: jsonBody({ notificarDespesas: { type: "boolean" } }, ["notificarDespesas"]),
        responses: resOk(),
      },
    },
    "/notificacoes/lidas": {
      patch: { tags: ["Notificações"], summary: "Marcar todas como lidas", responses: resOk() },
    },
    "/notificacoes/{id}/lida": {
      patch: {
        tags: ["Notificações"],
        summary: "Marcar notificação como lida",
        parameters: [paramId("id", "ID da notificação")],
        responses: resNoContent(),
      },
    },
    "/planos": {
      get: { tags: ["Assinaturas"], summary: "Listar planos Pro disponíveis", responses: resOk() },
    },
    "/assinaturas/me": {
      get: {
        tags: ["Assinaturas"],
        summary: "Consultar assinatura Pro e limites do usuário autenticado",
        responses: resOk(),
      },
    },
    "/assinaturas/pro/checkout": {
      post: {
        tags: ["Assinaturas"],
        summary: "Criar checkout Pro na AbacatePay para o usuário autenticado",
        requestBody: jsonBody({ ciclo: { type: "string", enum: ["mensal", "anual"] } }, ["ciclo"]),
        responses: {
          ...resCreated(),
          ...resConflict("Assinatura já ativa ou divergência de preço no provedor"),
        },
      },
    },
    "/assinaturas/cancel": {
      post: {
        tags: ["Assinaturas"],
        summary: "Cancelar assinatura/checkout Pro do usuário autenticado",
        responses: {
          ...resOk(),
          ...resConflict("Estado da assinatura não permite cancelamento"),
        },
      },
    },
    "/webhooks/abacatepay": {
      post: {
        tags: ["Assinaturas"],
        summary: "Receber webhook da AbacatePay (validação de secret + HMAC-SHA256)",
        parameters: [
          { name: "webhookSecret", in: "query", required: true, schema: { type: "string" } },
          { name: "X-Webhook-Signature", in: "header", required: true, schema: { type: "string" } },
        ],
        responses: {
          ...resOk("Evento processado"),
          "400": { description: "Corpo ou JSON inválido" },
          "401": { description: "Secret ou assinatura HMAC inválida" },
          ...resConflict("Checkout pendente ainda não persistido para retry"),
        },
      },
    },
    "/ia/grupos/rascunho": {
      post: {
        tags: ["IA"],
        summary: "Gerar rascunho de grupo e tarefas iniciais com Gemini",
        requestBody: jsonBody({ prompt: { type: "string" } }, ["prompt"]),
        responses: resOk(),
      },
    },
    "/internal/cron/lembretes": {
      get: {
        tags: ["Cron"],
        summary: "Executar emissão de lembretes de prazo (Authorization: Bearer CRON_SECRET)",
        responses: resOk(),
      },
    },
  },
} as const;
