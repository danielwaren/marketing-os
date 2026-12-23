import { useEffect, useState } from "react";
import type { OAuthAuthorizationDetails } from "@supabase/supabase-js";
import { ChefHat } from "lucide-react";

import {
  Alert,
  AlertDescription,
} from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { supabase } from "@/lib/supabase";

const PERMISSIONS = [
  "Ver tu calendario y tus archivos",
  "Subir diseños y crear historias en borrador",
  "Programar historias, cambiarles la hora o quitarlas del calendario",
];

const EXPIRED_MESSAGE =
  "Esta solicitud venció o no es válida. Vuelve a Claude y conecta marketing-OS de nuevo.";

function getHost(uri: string) {
  try {
    return new URL(uri).hostname;
  } catch {
    return uri;
  }
}

export default function ConsentPage() {
  const [details, setDetails] =
    useState<OAuthAuthorizationDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    async function load() {
      const authorizationId = new URLSearchParams(
        window.location.search
      ).get("authorization_id");

      if (!authorizationId) {
        setError(EXPIRED_MESSAGE);
        return;
      }

      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!user) {
        const next = `/oauth/consent?authorization_id=${encodeURIComponent(authorizationId)}`;

        window.location.replace(
          `/login?next=${encodeURIComponent(next)}`
        );
        return;
      }

      const { data, error: loadError } =
        await supabase.auth.oauth.getAuthorizationDetails(
          authorizationId
        );

      if (loadError || !data) {
        setError(EXPIRED_MESSAGE);
        return;
      }

      // Sin authorization_id, la persona ya lo había autorizado antes.
      if (!("authorization_id" in data)) {
        window.location.replace(data.redirect_url);
        return;
      }

      setDetails(data);
    }

    load().catch(() => setError(EXPIRED_MESSAGE));
  }, []);

  async function decide(approve: boolean) {
    if (!details) return;

    setSending(true);
    setError(null);

    const { oauth } = supabase.auth;
    const { error: decisionError } = approve
      ? await oauth.approveAuthorization(details.authorization_id)
      : await oauth.denyAuthorization(details.authorization_id);

    // Si sale bien, supabase-js lleva de vuelta a Claude.
    if (decisionError) {
      setError(EXPIRED_MESSAGE);
      setSending(false);
    }
  }

  const host = details ? getHost(details.redirect_uri) : "";
  const isClaude = host === "claude.ai" || host === "claude.com";

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4 sm:p-6">
      <div className="w-full max-w-md space-y-6">
        <div className="flex justify-center">
          <div className="flex size-12 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm shadow-primary/30">
            <ChefHat className="size-6" strokeWidth={2} />
          </div>
        </div>

        <Card>
          <CardContent className="space-y-5 px-6 py-2 sm:px-8">
            <h1 className="font-heading text-2xl font-semibold tracking-tight text-foreground">
              {details
                ? `¿Conectar ${details.client.name} con marketing-OS?`
                : "Conectar con marketing-OS"}
            </h1>

            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            {!details && !error && (
              <p
                className="text-sm text-muted-foreground"
                role="status"
              >
                Cargando...
              </p>
            )}

            {details && (
              <>
                <div className="text-sm text-foreground">
                  <p>Con tu cuenta {details.user.email} podrá:</p>
                  <ul className="mt-2 list-disc space-y-1 pl-5">
                    {PERMISSIONS.map((permission) => (
                      <li key={permission}>{permission}</li>
                    ))}
                  </ul>
                </div>

                <p className="text-sm text-muted-foreground">
                  Al aceptar vuelves a{" "}
                  <strong className="text-foreground">{host}</strong>.
                </p>

                {!isClaude && (
                  <Alert variant="destructive">
                    <AlertDescription>
                      Esta dirección no es de Claude. Si no la
                      reconoces, elige «No conectar».
                    </AlertDescription>
                  </Alert>
                )}

                <div className="flex flex-col gap-2 sm:flex-row-reverse">
                  <Button
                    size="lg"
                    className="h-11 w-full sm:flex-1"
                    disabled={sending}
                    onClick={() => decide(true)}
                  >
                    Conectar
                  </Button>
                  <Button
                    size="lg"
                    className="h-11 w-full sm:flex-1"
                    variant="outline"
                    disabled={sending}
                    onClick={() => decide(false)}
                  >
                    No conectar
                  </Button>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
