import type { Metadata } from "next";
import Script from "next/script";

const SITE_URL = "https://www.kairikos.com";
const PAGE_PATH = "/chatbot-gracias";

export const metadata: Metadata = {
  title: { absolute: "¡Gracias! Hemos recibido tu solicitud — Kairikos" },
  description:
    "Hemos recibido tu solicitud. Te escribiremos al correo que nos dejaste.",
  openGraph: {
    title: "¡Gracias! Hemos recibido tu solicitud — Kairikos",
    description:
      "Hemos recibido tu solicitud. Te escribiremos al correo que nos dejaste.",
    type: "website",
    locale: "es_ES",
    siteName: "Kairikos",
    url: `${SITE_URL}${PAGE_PATH}`,
  },
  twitter: {
    card: "summary_large_image",
    title: "¡Gracias! Hemos recibido tu solicitud — Kairikos",
    description:
      "Hemos recibido tu solicitud. Te escribiremos al correo que nos dejaste.",
  },
  alternates: {
    canonical: `${SITE_URL}${PAGE_PATH}`,
  },
};

type SearchParams = {
  ref?: string | string[];
  intake_id?: string | string[];
};

function firstParam(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

export default async function ChatbotGraciasPage(
  props: {
    searchParams: Promise<SearchParams>;
  }
) {
  const searchParams = await props.searchParams;
  const ref = firstParam(searchParams.ref);
  const intakeId = firstParam(searchParams.intake_id);

  const trackingPayload = JSON.stringify({
    event: "chatbot_gracias_view",
    ref,
    intake_id: intakeId,
    // Los dos vienen de la URL: sin escapar «<», un </script> en el enlace
    // cerraría el nuestro.
  }).replace(/</g, "\\u003c");

  return (
    <div className="mx-auto flex min-h-screen max-w-xl flex-col justify-center px-4 py-10 sm:px-6">
      <div className="card">
        <p className="text-xs font-semibold uppercase tracking-wider text-kairikos-accent2">
          Kairikos
        </p>

        <div className="mt-4 flex h-14 w-14 items-center justify-center rounded-full bg-kairikos-success/15 text-kairikos-success">
          <svg
            width="28"
            height="28"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <polyline points="20 6 9 17 4 12" />
          </svg>
        </div>

        <h1
          className="mt-4 text-2xl font-semibold tracking-tight sm:text-3xl"
          data-testid="gracias-title"
        >
          ¡Gracias! Hemos recibido tu solicitud.
        </h1>

        {/* Decía «te hemos enviado un email con el enlace mágico», y ese correo
            no lo manda nadie. El acceso inmediato es crear la cuenta. */}
        <p className="mt-3 text-sm text-kairikos-muted sm:text-base">
          Te escribiremos al correo que nos dejaste. Si prefieres no esperar, crea tu cuenta ahora y empieza a
          configurar tu chatbot.
        </p>

        <div className="mt-8 flex flex-col gap-2 sm:flex-row">
          <a
            href="/empezar?producto=chatbot"
            className="btn-primary"
            data-testid="gracias-cta-empezar"
          >
            Crear mi cuenta
          </a>
          <a
            href="https://kairikos.com"
            className="btn-ghost"
            data-testid="gracias-cta-home"
          >
            Volver a la web
          </a>
        </div>

        <p className="mt-6 text-xs text-kairikos-muted">
          ¿Alguna duda? Escríbenos a{" "}
          <a className="underline" href="mailto:hola@kairikos.com">
            hola@kairikos.com
          </a>
          .
        </p>
      </div>

      <p className="mt-6 text-center text-xs text-kairikos-muted">
        Kairikos · Chatbots de IA para negocios en español
      </p>

      <Script id="gracias-tracking" strategy="afterInteractive">
        {`window.dataLayer = window.dataLayer || []; window.dataLayer.push(${trackingPayload});`}
      </Script>
    </div>
  );
}
