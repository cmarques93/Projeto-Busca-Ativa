import { InterventionCase, UserRole, UserSession } from '../types';
import { isMasterAdminEmail } from './firebase';

/**
 * Perfis autorizados pela LGPD escolar a consultar dados sensíveis de estudantes
 * (fatores de vulnerabilidade, detalhes de atestados médicos, mediação familiar e Conselho Tutelar).
 */
export const PRIVILEGED_CONFIDENTIAL_ROLES: ReadonlyArray<UserRole> = [
  'super_admin',
  'admin_escola',
  'admin',
  'gestao_paac',
];

export function isPrivilegedConfidentialRole(role?: UserRole | string | null): boolean {
  if (!role) return false;
  return (PRIVILEGED_CONFIDENTIAL_ROLES as ReadonlyArray<string>).includes(role);
}

/**
 * Verifica se a sessão atual possui permissão plena para visualizar/editar dados sigilosos
 * (perfil privilegiado com sessão via Conta Google cadastrada confirmada).
 */
export function hasVerifiedConfidentialAccess(user?: UserSession | null): boolean {
  if (!user) return false;
  if (!isPrivilegedConfidentialRole(user.role)) return false;

  // Sessão explicitamente marcada como verificada via conta Google individual
  if (user.googleVerifiedForSensitiveData === true) return true;
  if (user.authMethod === 'google_individual') {
    return true;
  }

  // Fallback conservador: sessões sem confirmação explícita exigem revalidação da Conta Google
  return false;
}

/**
 * Indica se o usuário tem um perfil de gestão/administração elegível a dados sigilosos,
 * porém precisa confirmar sua Conta Google cadastrada antes de abrir dados confidenciais.
 */
export function needsGoogleElevationForConfidentialData(user?: UserSession | null): boolean {
  if (!user) return false;
  return isPrivilegedConfidentialRole(user.role) && !hasVerifiedConfidentialAccess(user);
}

/**
 * Avalia se o e-mail Google autenticado no navegador corresponde individualmente ao operador selecionado.
 * Contas compartilhadas sem vínculo individual retornam false até confirmação com a Conta Google cadastrada.
 */
export function doesGoogleEmailMatchOperator(
  googleEmail?: string | null,
  operator?: {
    id?: string;
    email?: string;
    username?: string;
    name?: string;
    role?: UserRole;
    notes?: string;
    isUniversal?: boolean;
  } | null
): boolean {
  const cleanEmail = (googleEmail || '').trim().toLowerCase();
  if (!cleanEmail || !operator) return false;

  if ((operator.role === 'super_admin' || operator.isUniversal || operator.id === 'usr-master') && isMasterAdminEmail(cleanEmail)) {
    return true;
  }

  const opEmail = (operator.email || '').trim().toLowerCase();
  if (opEmail && opEmail === cleanEmail) {
    return true;
  }

  const username = (operator.username || '').trim().toLowerCase();
  if (username && username.includes('@') && username === cleanEmail) {
    return true;
  }

  const notes = (operator.notes || '').toLowerCase();
  if (notes && notes.includes(cleanEmail)) {
    return true;
  }

  return false;
}

/**
 * Identifica se um caso de Busca Ativa envolve encaminhamento ou medida junto ao Conselho Tutelar / CRAS / Ministério Público.
 */
export function isConselhoTutelarCase(item?: InterventionCase | null): boolean {
  if (!item) return false;
  if (item.stage === 'encaminhado_cras_conselho' || item.priority === 'urgente_conselho') {
    return true;
  }
  const combined = `${item.reason || ''} ${(item.actionPlan || []).join(' ')} ${(item.actionLog || []).map(a => `${a.action || ''} ${a.notes || ''} ${a.result || ''}`).join(' ')}`.toLowerCase();
  return (
    combined.includes('conselho tutelar') ||
    combined.includes('ficai') ||
    combined.includes('ministério público') ||
    combined.includes('ministerio publico') ||
    combined.includes('cras')
  );
}
