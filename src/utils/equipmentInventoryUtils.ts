import { EquipmentCondition, EquipmentItem } from '../types';
import { getDemoStore, isDemoModeActive } from '../lib/demoSimulationStore';
import { lerCacheTablets } from '../lib/sheetsSyncService';

export interface ActiveNotebookInventorySummary {
  /** Total de itens cadastrados de Notebook/Chromebook (independente do status) */
  totalRegistered: number;
  /** Total de unidades ativas (status "Em uso") de Notebook/Chromebook */
  totalActive: number;
  notebooksActive: number;
  chromebooksActive: number;
  inRepairCount: number;
  brokenCount: number;
  byType: Array<{ tipo: string; active: number; total: number }>;
}

function normalizeSimple(value?: string): string {
  return (value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

export function normalizeEquipmentCondition(raw?: string): EquipmentCondition {
  if (raw === 'quebrado') return 'quebrado';
  if (raw === 'em_manutencao') return 'em_manutencao';
  return 'em_uso';
}

export function isNotebookOrChromebookItem(item?: Partial<EquipmentItem> | null): boolean {
  if (!item) return false;
  const combined = `${normalizeSimple(item.tipo)} ${normalizeSimple(item.nome)}`.trim();
  if (!combined) return false;
  if (
    combined.includes('tablet') ||
    combined.includes('ipad') ||
    combined.includes('projetor') ||
    combined.includes('data show') ||
    combined.includes('caixa de som')
  ) {
    return false;
  }
  return (
    combined.includes('notebook') ||
    combined.includes('chromebook') ||
    combined.includes('laptop')
  );
}

export function summarizeNotebookInventory(
  equipamentos?: Array<Partial<EquipmentItem>> | null
): ActiveNotebookInventorySummary {
  const list = Array.isArray(equipamentos) ? equipamentos : [];
  let totalRegistered = 0;
  let totalActive = 0;
  let notebooksActive = 0;
  let chromebooksActive = 0;
  let inRepairCount = 0;
  let brokenCount = 0;

  const typeMap = new Map<string, { tipo: string; active: number; total: number }>();

  for (const eq of list) {
    if (!isNotebookOrChromebookItem(eq)) continue;
    totalRegistered += 1;
    const cond = normalizeEquipmentCondition(eq.condicao);
    const tipoLabel = (eq.tipo || eq.nome || 'Notebook').trim() || 'Notebook';
    const tipoKey = normalizeSimple(tipoLabel);
    const entry = typeMap.get(tipoKey) || { tipo: tipoLabel, active: 0, total: 0 };
    entry.total += 1;

    if (cond === 'em_uso') {
      totalActive += 1;
      entry.active += 1;
      const combined = `${normalizeSimple(eq.tipo)} ${normalizeSimple(eq.nome)}`;
      if (combined.includes('chromebook')) {
        chromebooksActive += 1;
      } else {
        notebooksActive += 1;
      }
    } else if (cond === 'em_manutencao') {
      inRepairCount += 1;
    } else if (cond === 'quebrado') {
      brokenCount += 1;
    }

    typeMap.set(tipoKey, entry);
  }

  return {
    totalRegistered,
    totalActive,
    notebooksActive,
    chromebooksActive,
    inRepairCount,
    brokenCount,
    byType: Array.from(typeMap.values()).sort((a, b) => a.tipo.localeCompare(b.tipo, 'pt-BR')),
  };
}

/**
 * Leitura síncrona do inventário ativo de Notebooks/Chromebooks (status "Em uso")
 * do Gerenciador Central -> Equipamentos (respeitando escola, ano letivo e Modo Simulação).
 */
export function getActiveNotebookInventorySync(
  schoolId?: string,
  academicYear?: number
): ActiveNotebookInventorySummary {
  if (isDemoModeActive()) {
    const demoStore = getDemoStore();
    return summarizeNotebookInventory(demoStore?.tablets?.equipamentos || []);
  }
  const cached = lerCacheTablets(schoolId, academicYear);
  return summarizeNotebookInventory(cached?.equipamentos || []);
}
