import { badRequest } from './AppError';

type RuleType = 'string' | 'email' | 'number' | 'boolean' | 'date' | 'array' | 'object';

/** Shared phone number rule (matches frontend/src/app/shared/validators.ts): 9-15 digits/spaces/hyphens, optional leading +. */
export const PHONE_RE = /^\+?[0-9][0-9\s-]{8,14}$/;

export interface Rule {
  type: RuleType;
  required?: boolean;
  /** True only for optional fields that callers are allowed to clear with null or "". */
  nullable?: boolean;
  min?: number; // string length / number value / array length
  max?: number;
  enum?: readonly (string | number)[];
  pattern?: RegExp;
}

export interface FieldError {
  field: string;
  rule: string;
  params?: Record<string, unknown>;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function check(field: string, value: unknown, rule: Rule): FieldError | null {
  const err = (r: string, params?: Record<string, unknown>) => ({ field, rule: r, params });
  if (value === undefined) {
    return rule.required ? err('required') : null;
  }
  if (value === null || value === '') {
    if (rule.nullable && !rule.required) return null;
    if (value === null) return rule.required ? err('required') : err('type');
    if (rule.min !== undefined && (rule.type === 'string' || rule.type === 'email') && !rule.required) {
      return err('minlength', { min: rule.min });
    }
    return err('required');
  }
  switch (rule.type) {
    case 'string':
    case 'email': {
      if (typeof value !== 'string') return err('type');
      const v = value.trim();
      if (!v) return rule.nullable && !rule.required ? null : err('required');
      if (rule.type === 'email' && !EMAIL_RE.test(v)) return err('email');
      if (rule.min !== undefined && v.length < rule.min) return err('minlength', { min: rule.min });
      if (rule.max !== undefined && v.length > rule.max) return err('maxlength', { max: rule.max });
      if (rule.pattern && !rule.pattern.test(v)) return err('pattern');
      break;
    }
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return err('type');
      if (rule.min !== undefined && value < rule.min) return err('min', { min: rule.min });
      if (rule.max !== undefined && value > rule.max) return err('max', { max: rule.max });
      break;
    }
    case 'boolean':
      if (typeof value !== 'boolean') return err('type');
      break;
    case 'date':
      if ((typeof value !== 'string' && !(value instanceof Date)) || Number.isNaN(new Date(value).getTime())) return err('date');
      break;
    case 'array':
      if (!Array.isArray(value)) return err('type');
      if (rule.min !== undefined && value.length < rule.min) return err('minItems', { min: rule.min });
      if (rule.max !== undefined && value.length > rule.max) return err('maxItems', { max: rule.max });
      break;
    case 'object':
      if (typeof value !== 'object' || Array.isArray(value)) return err('type');
      break;
  }
  if (rule.enum && !rule.enum.includes(value as string | number)) return err('enum');
  return null;
}

/** Validates `data` against `rules`; throws VALIDATION_ERROR with per-field details. */
export function validate(data: unknown, rules: Record<string, Rule>): void {
  const source = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const errors = Object.entries(rules)
    .map(([field, rule]) => check(field, source[field], rule))
    .filter((e): e is FieldError => e !== null);
  if (errors.length) throw badRequest('VALIDATION_ERROR', 'Invalid input', errors);
}

export const isObjectId = (v: unknown): v is string => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);
