// Conector (servidor MCP) de marketing-OS para Claude y Duet.
// La persona entra con su cuenta de marketing-OS (OAuth de Supabase Auth)
// y cada llamada usa su sesión: nunca la clave de servicio.
import { ToolError, TOOLS } from "./tools.ts";

declare const Deno: {
  env: { get(name: string): string | undefined };
  serve(
    handler: (request: Request) => Response | Promise<Response>
  ): void;
};

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const RESOURCE = `${SUPABASE_URL}/functions/v1/mcp`;
const METADATA_PATH = "/.well-known/oauth-protected-resource";
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];

const INSTRUCTIONS = `marketing-OS programa las historias de Instagram del negocio.
Orden de trabajo: exporta el diseño de Canva, subir_archivo, crear_borrador, muéstralo a la persona y solo con su sí usa programar.
Los diseños que la persona ya dejó listos en Canva se usan tal cual. El menú del día lo dicta la persona: no inventes platos, precios ni horarios.
Todas las horas son de Chile, región de Magallanes. No programes Instagram en Metricool: saldría dos veces.`;

interface RpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function json(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {}
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...headers,
    },
  });
}

async function hasValidSession(token: string) {
  const response = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: ANON_KEY, Authorization: `Bearer ${token}` },
  });

  return response.ok;
}

async function callTool(token: string, params: Record<string, unknown>) {
  const tool = TOOLS.find((item) => item.name === params.name);

  if (!tool) return null;

  try {
    const result = await tool.run(
      {
        supabaseUrl: SUPABASE_URL,
        anonKey: ANON_KEY,
        token,
        now: Date.now,
      },
      (params.arguments ?? {}) as Record<string, unknown>
    );

    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
  } catch (error) {
    if (!(error instanceof ToolError)) console.error(error);

    return {
      isError: true,
      content: [
        {
          type: "text",
          text:
            error instanceof ToolError
              ? error.message
              : "Algo falló en marketing-OS. Mira el calendario antes de repetir la acción.",
        },
      ],
    };
  }
}

Deno.serve(async (request) => {
  if (new URL(request.url).pathname.endsWith(METADATA_PATH)) {
    return json({
      resource: RESOURCE,
      resource_name: "marketing-OS",
      authorization_servers: [`${SUPABASE_URL}/auth/v1`],
      bearer_methods_supported: ["header"],
      scopes_supported: ["email"],
    });
  }

  const token = request.headers
    .get("authorization")
    ?.match(/^Bearer (.+)$/i)?.[1];

  if (!token || !(await hasValidSession(token))) {
    return json({ error: "Inicia sesión en marketing-OS." }, 401, {
      "WWW-Authenticate": `Bearer resource_metadata="${RESOURCE}${METADATA_PATH}"${
        token ? ', error="invalid_token"' : ""
      }`,
    });
  }

  if (request.method !== "POST") {
    return json({ error: "Método no permitido." }, 405, {
      Allow: "POST",
    });
  }

  let message: RpcMessage;

  try {
    message = await request.json();
  } catch {
    message = {};
  }

  const fail = (code: number, text: string, status = 200) =>
    json(
      {
        jsonrpc: "2.0",
        id: message?.id ?? null,
        error: { code, message: text },
      },
      status
    );

  if (message?.jsonrpc !== "2.0" || typeof message.method !== "string") {
    return fail(-32600, "Solicitud no válida.", 400);
  }

  // Los avisos no llevan respuesta.
  if (message.id === undefined) {
    return new Response(null, { status: 202 });
  }

  const reply = (result: unknown) =>
    json({ jsonrpc: "2.0", id: message.id, result });
  const params = message.params ?? {};

  switch (message.method) {
    case "initialize":
      return reply({
        protocolVersion: VERSIONS.includes(String(params.protocolVersion))
          ? params.protocolVersion
          : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: {
          name: "marketing-os",
          title: "marketing-OS",
          version: "1.0.0",
        },
        instructions: INSTRUCTIONS,
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({
        tools: TOOLS.map(({ run: _run, ...tool }) => tool),
      });
    case "tools/call": {
      const result = await callTool(token, params);

      return result
        ? reply(result)
        : fail(-32602, "Esa acción no existe.");
    }
    default:
      return fail(-32601, "Método desconocido.");
  }
});
