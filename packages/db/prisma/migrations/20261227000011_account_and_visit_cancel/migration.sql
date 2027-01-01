-- Confirmação do e-mail de quem cria empresa e cancelamento de visita registrada por engano. Só acrescenta estruturas.

-- AlterTable
ALTER TABLE "staff_users" ADD COLUMN     "email_verified_at" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "visits" ADD COLUMN     "cancel_reason" TEXT,
ADD COLUMN     "cancelled_at" TIMESTAMPTZ(3),
ADD COLUMN     "cancelled_by" UUID;

ALTER TABLE staff_tokens DROP CONSTRAINT purpose_known;
ALTER TABLE staff_tokens ADD CONSTRAINT purpose_known CHECK (purpose IN ('invite', 'password_reset', 'email_confirm'));
ALTER TABLE visits ADD CONSTRAINT cancel_complete CHECK ((cancelled_at IS NULL) = (cancelled_by IS NULL) AND (cancelled_at IS NULL) = (cancel_reason IS NULL));

-- Contas que já existem continuam funcionando sem confirmar.
UPDATE staff_users SET email_verified_at = created_at;
