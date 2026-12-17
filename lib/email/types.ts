type Recipient = {
  to: string;
  name: string;
  // Stable identifier of the action occurrence, never a password or API key.
  eventId: string;
};

export type EmailEvent = Recipient &
  (
    | { action: "WELCOME" }
    | {
        action: "PURCHASE_ACTIVATED" | "PLAN_RENEWED";
        plan: "CREATOR" | "PROFESSIONAL";
      }
    | { action: "PAYMENT_RECEIPT"; paymentId: string }
    | {
        action:
          | "CANCELLATION_SCHEDULED"
          | "PLAN_RENEWAL_REMINDER"
          | "PLAN_EXPIRY_REMINDER"
          | "PLAN_ACCESS_ENDED";
        periodEnd: string;
      }
    | { action: "PASSWORD_RESET_REQUESTED"; resetUrl: string }
    | { action: "PASSWORD_RESET_COMPLETED" }
    | { action: "ACCOUNT_DELETION_CODE"; code: string }
  );

export type EmailResult =
  | { status: "sent"; id: string }
  | { status: "skipped"; reason: "disabled" | "not_configured" }
  | {
      status: "failed";
      reason:
        "invalid_event" | "provider_error" | "transport_error" | "render_error";
    };

export type SendEmailAction = (event: EmailEvent) => Promise<EmailResult>;
