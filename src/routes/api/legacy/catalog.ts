import { createFileRoute } from "@tanstack/react-router";
import {
  canIssueTickets,
  jsonError,
  listTicketCatalog,
  requireUserId,
  userSupabaseFromRequest,
} from "@/lib/legacy-operator.server";

export const Route = createFileRoute("/api/legacy/catalog")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = userSupabaseFromRequest(request);
          if ("error" in auth) return auth.error;
          const userId = await requireUserId(auth.supabase);
          if (!userId) return jsonError("Sesión inválida", 401);
          if (!(await canIssueTickets(auth.supabase, userId))) {
            return jsonError("No tenés permiso para sacar turnos", 403);
          }
          const catalog = await listTicketCatalog(auth.supabase);
          return Response.json(catalog);
        } catch (e) {
          return jsonError(e instanceof Error ? e.message : "Error al cargar trámites", 500);
        }
      },
    },
  },
});
