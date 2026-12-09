import type { EmailSender } from "./ports.js";

/** Development email sender: records messages instead of sending them. A real
 *  provider is wired in a later stage. Also used by tests to read the one-time
 *  link that would have been emailed. */
export class CapturingEmailSender implements EmailSender {
  readonly sent: { to: string; subject: string; body: string }[] = [];
  async send(message: { to: string; subject: string; body: string }): Promise<void> {
    this.sent.push(message);
  }
  /** The most recent message sent to an address, if any. */
  lastTo(to: string): { to: string; subject: string; body: string } | undefined {
    return [...this.sent].reverse().find((m) => m.to === to);
  }
}

/** Pull the token out of a verification/reset/consent link in an email body. */
export function tokenFromEmail(body: string): string | null {
  const m = body.match(/[?&]token=([A-Za-z0-9_-]+)/);
  return m ? m[1]! : null;
}
