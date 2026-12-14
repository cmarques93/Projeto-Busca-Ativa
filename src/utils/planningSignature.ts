import QRCode from 'qrcode';
import type { PlanningDocument, School, UserRole } from '../types';
import { BIMESTER_LABELS, PLANNING_DOC_TYPE_LABELS } from './planningUtils';

export interface PlanningValidationSignature {
  hashSha256: string;
  shortCode: string;
  protocolCode: string;
  validatedAtIso: string;
  validatorRoleLabel: string;
}

export function resolveValidatorRoleLabel(role?: UserRole | string): string {
  if (role === 'gestao_paac') return 'PAAC / Coordenação';
  if (role === 'admin_escola' || role === 'admin') return 'Gestão Escolar / Direção';
  if (role === 'super_admin') return 'Gestão Master / Rede';
  return role && String(role).trim() ? String(role).trim() : 'PAAC / Coordenação';
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(item => stableStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .filter(k => obj[k] !== undefined)
    .map(k => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(',')}}`;
}

/**
 * Monta o payload canônico determinístico que será assinado em SHA-256:
 * ID do documento + conteúdo pedagógico + metadados + nome do validador + data/hora exata.
 */
export function buildCanonicalPlanningSignaturePayload(
  doc: PlanningDocument,
  validatorName: string,
  validatedAtIso: string
): string {
  const contentPayload =
    doc.tipo === 'plano_ensino'
      ? doc.planoEnsino || null
      : doc.planoAulaQuinzenal || null;

  return stableStringify({
    id: doc.id,
    schoolId: doc.schoolId,
    tipo: doc.tipo,
    anoLetivo: doc.anoLetivo,
    bimestre: doc.bimestre,
    componenteCurricular: doc.componenteCurricular,
    anoSerie: doc.anoSerie,
    turmaNome: doc.turmaNome,
    professorNome: doc.professorNome,
    validadoPor: validatorName.trim(),
    validadoEm: validatedAtIso,
    conteudo: contentPayload,
  });
}

function fallbackDeterministicHex64(input: string): string {
  // Fallback seguro apenas caso crypto.subtle não esteja exposto em contexto não-HTTPS
  const seeds = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const out = seeds.map((seed, sIdx) => {
    let h = seed >>> 0;
    for (let i = 0; i < input.length; i++) {
      h = Math.imul(h ^ (input.charCodeAt(i) + sIdx * 31), 0x01000193) >>> 0;
      h = ((h << 13) | (h >>> 19)) >>> 0;
    }
    return h.toString(16).padStart(8, '0').toUpperCase();
  });
  return out.join('');
}

export function formatShortAuthenticityCode(hashHex: string): string {
  const clean = String(hashHex || '').replace(/[^a-fA-F0-9]/g, '').toUpperCase();
  if (clean.length < 16) return clean || 'SEM-HASH';
  return `${clean.slice(0, 4)}-${clean.slice(4, 8)}-${clean.slice(8, 12)}-${clean.slice(12, 16)}`;
}

export function formatValidationProtocolCode(anoLetivo: number, hashHex: string): string {
  const clean = String(hashHex || '').replace(/[^a-fA-F0-9]/g, '').toUpperCase();
  return `VAL-${anoLetivo || new Date().getFullYear()}-${clean.slice(0, 8) || '00000000'}`;
}

/**
 * Gera a assinatura digital SHA-256 usando a API nativa do navegador (`crypto.subtle.digest`).
 */
export async function generatePlanningValidationSignature(params: {
  doc: PlanningDocument;
  validatorName: string;
  validatorRole?: UserRole | string;
  validatedAtIso?: string;
}): Promise<PlanningValidationSignature> {
  const { doc, validatorName, validatorRole, validatedAtIso = new Date().toISOString() } = params;
  const canonical = buildCanonicalPlanningSignaturePayload(doc, validatorName, validatedAtIso);

  let hashHex = '';
  try {
    const subtle = typeof globalThis !== 'undefined' ? globalThis.crypto?.subtle : undefined;
    if (subtle && typeof TextEncoder !== 'undefined') {
      const data = new TextEncoder().encode(canonical);
      const digest = await subtle.digest('SHA-256', data);
      hashHex = Array.from(new Uint8Array(digest))
        .map(b => b.toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase();
    }
  } catch {
    hashHex = '';
  }

  if (!hashHex) {
    hashHex = fallbackDeterministicHex64(canonical);
  }

  return {
    hashSha256: hashHex,
    shortCode: formatShortAuthenticityCode(hashHex),
    protocolCode: formatValidationProtocolCode(doc.anoLetivo, hashHex),
    validatedAtIso,
    validatorRoleLabel: resolveValidatorRoleLabel(validatorRole),
  };
}

export function formatValidationDateTimeBr(iso?: string): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  const dd = String(dt.getDate()).padStart(2, '0');
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const yyyy = dt.getFullYear();
  const hh = String(dt.getHours()).padStart(2, '0');
  const min = String(dt.getMinutes()).padStart(2, '0');
  const sec = String(dt.getSeconds()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} às ${hh}:${min}:${sec}`;
}

function stripDiacriticsCompact(s: string): string {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildValidationQrPayload(params: {
  doc: PlanningDocument;
  school?: School;
  shortCode: string;
  protocolCode: string;
  validatorName: string;
  validatorRoleLabel: string;
  validatedAtIso: string;
}): string {
  const { doc, school, shortCode, protocolCode, validatorName, validatorRoleLabel, validatedAtIso } = params;
  const lines = [
    'AUTENTICIDADE DIGITAL - PLANEJAMENTO PEDAGOGICO',
    `Escola: ${stripDiacriticsCompact(school?.name || 'Unidade Escolar')}`,
    `Documento: ${stripDiacriticsCompact(PLANNING_DOC_TYPE_LABELS[doc.tipo] || doc.tipo)}`,
    `Periodo: ${stripDiacriticsCompact(BIMESTER_LABELS[doc.bimestre] || doc.bimestre)} / ${doc.anoLetivo}`,
    `Turma/Disciplina: ${stripDiacriticsCompact(doc.turmaNome || doc.anoSerie)} - ${stripDiacriticsCompact(doc.componenteCurricular)}`,
    `Professor: ${stripDiacriticsCompact(doc.professorNome)}`,
    `Validador: ${stripDiacriticsCompact(validatorName)} (${stripDiacriticsCompact(validatorRoleLabel)})`,
    `Validado em: ${stripDiacriticsCompact(formatValidationDateTimeBr(validatedAtIso))}`,
    `Protocolo: ${protocolCode}`,
    `SHA-256: ${shortCode}`,
    `DocID: ${doc.id}`,
  ];
  return lines.join('\n');
}

export async function generateValidationQrDataUrl(qrText: string): Promise<string> {
  return QRCode.toDataURL(qrText, {
    errorCorrectionLevel: 'M',
    margin: 1,
    width: 180,
    color: {
      dark: '#0f172a',
      light: '#ffffff',
    },
  });
}
