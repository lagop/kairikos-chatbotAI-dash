import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getSession } from '@/lib/session';
import { PageHeading } from '@/components/portal/PageHeading';
import { getMetaCredentialStatus, resolveActiveMetaCredentials } from '@/lib/meta-credentials';
import { deriveMetaWebhookVerifyToken, metaWebhookCallbackUrl } from '@/lib/meta-webhook';
import { MetaWebhookSetup } from '@/components/admin/MetaWebhookSetup';
import { MetaCredentialsPanel } from '@/components/portal/MetaCredentialsPanel';
import { MetaSignupDiagnosticPanel } from '@/components/admin/MetaSignupDiagnosticPanel';
import { recallSignupConfigId } from '@/lib/meta-signup-extras';
import { adminLoginPathFor } from '@/lib/login-return';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Meta · Admin',
  description: 'Credenciales de la app de Meta para los canales del chatbot y la Coexistence de recall.',
  alternates: { canonical: '/admin/portal/settings/meta' },
  robots: { index: false, follow: false },
};

export default async function AdminMetaSettingsPage() {
  const session = await getSession();
  if (!session.isOperator) {
    redirect(adminLoginPathFor('/admin/portal/settings/meta'));
  }

  const status = await getMetaCredentialStatus();
  // El token se deriva del App Secret activo (BD o, de respaldo, .env).
  const credentials = await resolveActiveMetaCredentials().catch(() => null);
  const verifyToken = credentials?.appSecret ? deriveMetaWebhookVerifyToken(credentials.appSecret) : null;

  return (
    <div className="space-y-6">
      <PageHeading
        eyebrow="Operador"
        title="Meta (WhatsApp/Messenger/Instagram)"
        description="Credenciales de la app de Meta que usan los canales del chatbot y la Coexistence de recall, sin tocar el .env del VPS."
        actions={
          <Link href="/admin/portal/clients" className="btn-ghost">
            ← Volver a clientes
          </Link>
        }
      />
      <MetaCredentialsPanel initialStatus={status} />
      <MetaWebhookSetup callbackUrl={metaWebhookCallbackUrl()} verifyToken={verifyToken} />
      <MetaSignupDiagnosticPanel
        appId={status.appId}
        configId={status.configId}
        pagesConfigId={status.pagesConfigId}
        recallConfigId={recallSignupConfigId(status)}
      />
    </div>
  );
}
