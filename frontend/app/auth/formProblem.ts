import type { AuthMessageKey } from "../lib/authErrors";

export type FieldName = "username" | "email" | "password" | "confirmPassword" | "currentPassword";

export interface FormProblem {
  message: string;
  /** The field to put right, when the message is about one. */
  field?: FieldName;
  /** A refusal by our own routes: a key of AUTH_MESSAGES. */
  code?: string;
}

const FIELD_BY_CODE: Partial<Record<AuthMessageKey, FieldName>> = {
  invalidUsername: "username",
  usernameUnavailable: "username",
  invalidEmail: "email",
  weakPassword: "password",
  passwordTooLong: "password",
  samePassword: "password",
  currentPasswordRequired: "currentPassword",
  currentPasswordIncorrect: "currentPassword",
};

/**
 * Ties a field to the message about it, so that a screen reader reads the
 * message again when the visitor goes back to the field. Spread it on the
 * input. `errorId`: the id of the form's <FormError>.
 */
export function problemProps(problem: FormProblem | null, field: FieldName, errorId?: string) {
  const wrong = problem?.field ?? FIELD_BY_CODE[problem?.code as AuthMessageKey];
  if (wrong !== field) return {};
  return { "aria-invalid": true, "aria-describedby": errorId ?? FORM_ERROR_ID } as const;
}

export const FORM_ERROR_ID = "form-error";
