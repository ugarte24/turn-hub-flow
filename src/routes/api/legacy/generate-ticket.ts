import { createFileRoute } from "@tanstack/react-router";
import {
  generateTicketLegacy,
  jsonError,
  requireUserId,
  userSupabaseFromRequest,
} from "@/lib/legacy-operator.server";

export const Route = createFileRoute("/api/legacy/generate-ticket")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const auth = userSupabaseFromRequest(request);
          if ("error" in auth) return auth.error;
          const userId = await requireUserId(auth.supabase);
          if (!userId) return jsonError("Sesión inválida", 401);

          const body = (await request.json()) as {
            areaId?: string;
            procedureId?: string;
            preferential?: boolean;
            idempotencyKey?: string;
          };
          const ticket = await generateTicketLegacy(auth.supabase, userId, {
            areaId: String(body.areaId ?? ""),
            procedureId: String(body.procedureId ?? ""),
            preferential: !!body.preferential,
            idempotencyKey: String(body.idempotencyKey ?? ""),
          });
          return Response.json({ ticket });
        } catch (e) {
          return jsonError(e instanceof Error ? e.message : "Error al sacar turno", 500);
        }
      },
    },
  },
});
