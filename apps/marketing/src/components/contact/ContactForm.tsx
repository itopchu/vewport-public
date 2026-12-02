'use client';

import { useState } from 'react';
import { buttonVariants } from '@/components/v3/button-variants';

/**
 * Contact form copy. Every visible string is passed in as a prop so the
 * component is fully localized by the server route (which resolves the
 * catalog via `getMessages(locale).contact`). The component itself never
 * calls `getMessages` — it stays a pure, translation-agnostic client island.
 *
 * v3 "clean, type-led" island: v3 token inputs + the shared `buttonVariants`
 * submit; no decorative icons. All fields, validation, i18n labels, mailboxes,
 * honeypot, and submit behaviour are preserved exactly.
 */
export interface ContactFormCopy {
  /** Field labels. */
  labelName: string;
  labelEmail: string;
  labelCompany: string;
  labelTopic: string;
  labelMessage: string;
  /** Placeholders. */
  placeholderName: string;
  placeholderEmail: string;
  placeholderCompany: string;
  placeholderMessage: string;
  /** Topic <select> option labels. */
  topicSales: string;
  topicSupport: string;
  topicSecurity: string;
  topicOther: string;
  /** Small "(optional)" tag appended to non-required field labels. */
  optionalTag: string;
  /** Submit button — idle + in-flight labels. */
  submit: string;
  sending: string;
  /** Success panel that replaces the form once the lead is accepted. */
  successTitle: string;
  successBody: string;
  /** Inline validation messages for the required fields. */
  errorRequiredName: string;
  errorRequiredEmail: string;
  errorInvalidEmail: string;
  errorRequiredMessage: string;
  /** Top-level submit failure message (network / non-2xx). */
  errorMessage: string;
}

/** Topic values accepted by the API (`POST /v1/leads`). */
type LeadTopic = 'sales' | 'support' | 'security' | 'other';

/** Submission lifecycle. */
type SubmitStatus = 'idle' | 'sending' | 'success' | 'error';

/** Which required fields currently fail client validation, and why. */
interface FieldErrors {
  name?: string;
  email?: string;
  message?: string;
}

interface ContactFormProps {
  copy: ContactFormCopy;
  /** API origin, e.g. `https://api.vewport.com`. The form POSTs to
   *  `${apiBase}/leads`. An empty string means same-origin. */
  apiBase: string;
}

/** Conservative email check — mirrors the API's `@IsEmail()` intent without
 *  trying to be RFC-perfect. The server is the real authority. */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Shared v3 field surface — flat token input, accent focus ring, 44px tall. */
const FIELD =
  'h-11 w-full rounded-md border border-line bg-bg-elevated px-3 text-sm text-ink-1 placeholder:text-ink-3 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-ring';

export function ContactForm({ copy, apiBase }: ContactFormProps): JSX.Element {
  const [name, setName] = useState<string>('');
  const [email, setEmail] = useState<string>('');
  const [company, setCompany] = useState<string>('');
  const [topic, setTopic] = useState<LeadTopic>('sales');
  const [message, setMessage] = useState<string>('');
  // Honeypot — real users never see or fill this. A non-empty value is sent
  // verbatim so the server can silently drop the bot (it still returns 200).
  const [website, setWebsite] = useState<string>('');

  const [status, setStatus] = useState<SubmitStatus>('idle');
  const [errors, setErrors] = useState<FieldErrors>({});

  const validate = (): FieldErrors => {
    const next: FieldErrors = {};
    if (name.trim().length === 0) {
      next.name = copy.errorRequiredName;
    }
    if (email.trim().length === 0) {
      next.email = copy.errorRequiredEmail;
    } else if (!EMAIL_PATTERN.test(email.trim())) {
      next.email = copy.errorInvalidEmail;
    }
    if (message.trim().length === 0) {
      next.message = copy.errorRequiredMessage;
    }
    return next;
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();

    const validationErrors = validate();
    setErrors(validationErrors);
    if (Object.keys(validationErrors).length > 0) {
      return;
    }

    setStatus('sending');
    try {
      const response = await fetch(`${apiBase}/leads`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim(),
          company: company.trim() || undefined,
          topic,
          message: message.trim(),
          website,
        }),
      });

      if (!response.ok) {
        setStatus('error');
        return;
      }

      setStatus('success');
    } catch {
      setStatus('error');
    }
  };

  if (status === 'success') {
    return (
      <div
        className="ip-panel flex flex-col items-start gap-2 p-6 sm:p-8"
        role="status"
        aria-live="polite"
        data-testid="contact-success"
      >
        <h2 className="t-card-title text-ink-1">{copy.successTitle}</h2>
        <p className="max-w-md text-sm leading-relaxed text-ink-2">{copy.successBody}</p>
      </div>
    );
  }

  const sending = status === 'sending';

  return (
    <form
      className="ip-panel space-y-4 p-6 sm:p-7"
      onSubmit={handleSubmit}
      noValidate
      data-testid="contact-form"
    >
      {/* Name */}
      <div className="space-y-1.5">
        <label htmlFor="contact-name" className="block text-sm font-medium text-ink-1">
          {copy.labelName}
        </label>
        <input
          id="contact-name"
          name="name"
          type="text"
          required
          autoComplete="name"
          placeholder={copy.placeholderName}
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-invalid={errors.name ? true : undefined}
          aria-describedby={errors.name ? 'contact-name-error' : undefined}
          className={FIELD}
        />
        {errors.name ? (
          <p id="contact-name-error" className="text-[0.8125rem] text-red-400">
            {errors.name}
          </p>
        ) : null}
      </div>

      {/* Email */}
      <div className="space-y-1.5">
        <label htmlFor="contact-email" className="block text-sm font-medium text-ink-1">
          {copy.labelEmail}
        </label>
        <input
          id="contact-email"
          name="email"
          type="email"
          required
          autoComplete="email"
          placeholder={copy.placeholderEmail}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          aria-invalid={errors.email ? true : undefined}
          aria-describedby={errors.email ? 'contact-email-error' : undefined}
          className={FIELD}
        />
        {errors.email ? (
          <p id="contact-email-error" className="text-[0.8125rem] text-red-400">
            {errors.email}
          </p>
        ) : null}
      </div>

      {/* Company (optional) */}
      <div className="space-y-1.5">
        <label htmlFor="contact-company" className="block text-sm font-medium text-ink-1">
          {copy.labelCompany}{' '}
          <span className="font-normal text-ink-3">{copy.optionalTag}</span>
        </label>
        <input
          id="contact-company"
          name="company"
          type="text"
          autoComplete="organization"
          placeholder={copy.placeholderCompany}
          value={company}
          onChange={(e) => setCompany(e.target.value)}
          className={FIELD}
        />
      </div>

      {/* Topic */}
      <div className="space-y-1.5">
        <label htmlFor="contact-topic" className="block text-sm font-medium text-ink-1">
          {copy.labelTopic}
        </label>
        <select
          id="contact-topic"
          name="topic"
          value={topic}
          onChange={(e) => setTopic(e.target.value as LeadTopic)}
          className={FIELD}
        >
          <option value="sales">{copy.topicSales}</option>
          <option value="support">{copy.topicSupport}</option>
          <option value="security">{copy.topicSecurity}</option>
          <option value="other">{copy.topicOther}</option>
        </select>
      </div>

      {/* Message */}
      <div className="space-y-1.5">
        <label htmlFor="contact-message" className="block text-sm font-medium text-ink-1">
          {copy.labelMessage}
        </label>
        <textarea
          id="contact-message"
          name="message"
          required
          rows={5}
          placeholder={copy.placeholderMessage}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          aria-invalid={errors.message ? true : undefined}
          aria-describedby={errors.message ? 'contact-message-error' : undefined}
          className="w-full rounded-md border border-line bg-bg-elevated px-3 py-2 text-sm text-ink-1 placeholder:text-ink-3 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-ring"
        />
        {errors.message ? (
          <p id="contact-message-error" className="text-[0.8125rem] text-red-400">
            {errors.message}
          </p>
        ) : null}
      </div>

      {/* Honeypot — visually hidden, kept out of the tab order and the
          accessibility tree. Real users leave it blank; bots fill it. */}
      <div className="sr-only" aria-hidden="true">
        <label htmlFor="contact-website">Website</label>
        <input
          id="contact-website"
          name="website"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={website}
          onChange={(e) => setWebsite(e.target.value)}
        />
      </div>

      <button
        type="submit"
        disabled={sending}
        className={buttonVariants({ variant: 'primary', className: 'w-full' })}
        data-testid="contact-submit"
      >
        {sending ? copy.sending : copy.submit}
      </button>

      {/* Top-level error — announced politely without stealing focus. */}
      <div aria-live="polite" role="status">
        {status === 'error' ? (
          <p className="text-[0.8125rem] text-red-400" data-testid="contact-error">
            {copy.errorMessage}
          </p>
        ) : null}
      </div>
    </form>
  );
}
