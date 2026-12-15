import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Edit2,
  Laptop,
  Monitor,
  Package,
  Plus,
  RefreshCw,
  Save,
  Search,
  SlidersHorizontal,
  Tablet,
  Trash2,
  X,
} from 'lucide-react';
import {
  DEFAULT_ACADEMIC_YEAR,
  EquipmentCondition,
  EquipmentItem,
  SchoolClass,
  UserSession,
} from '../types';
import { storageService } from '../data/storageService';
import { DEFAULT_SCHOOL_ID } from '../data/fallbackData';
import { getActiveAcademicYear, normalizeAcademicYear } from '../lib/academicYearState';
import {
  carregarTabletsSeguro,
  lerCacheTablets,
  salvarReservaTabletsSeguro,
} from '../lib/sheetsSyncService';
import { registrarAuditoria } from '../lib/auditService';
import tabletsBaseline from '../data/tabletsBaseline.json';
import { useAcademicYear } from '../contexts/AcademicYearContext';
import type { TabletsDatabase } from './TabletsManager';

interface EquipmentInventoryManagerProps {
  schoolId?: string;
  classes: SchoolClass[];
  currentUser: UserSession;
  activeAcademicYear?: number;
  onInventoryUpdated?: (count: number) => void;
}

const DEFAULT_TABLETS_COUNT = 23;

const SUGGESTED_EQUIPMENT_TYPES = [
  'Carrinho de Tablets 01',
  'Carrinho de Tablets 02',
  'Notebooks',
  'Projetor / Caixa de Som',
  'Tablet',
  'Chromebook',
  'Notebook Samsung',
  'Notebook',
  'Computador',
  'Projetor / Data Show',
  'Caixa de Som',
  'Kit Robótica',
];

const QUICK_INVENTORY_PRESETS = [
  { tipo: 'Carrinho de Tablets 01', total: 20, emReparo: 0, quebrado: 0 },
  { tipo: 'Carrinho de Tablets 02', total: 20, emReparo: 0, quebrado: 0 },
  { tipo: 'Notebooks', total: 15, emReparo: 0, quebrado: 0 },
  { tipo: 'Projetor / Caixa de Som', total: 3, emReparo: 0, quebrado: 0 },
];

export const EQUIPMENT_STATUS_META: Record<
  EquipmentCondition,
  { label: string; description: string; badgeClass: string }
> = {
  em_uso: {
    label: 'Em uso',
    description: 'Disponível para agendamento',
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-300',
  },
  em_manutencao: {
    label: 'Em reparo',
    description: 'Em assistência ou manutenção',
    badgeClass: 'bg-amber-100 text-amber-800 border-amber-300',
  },
  quebrado: {
    label: 'Quebrado/Avariado',
    description: 'Indisponível por dano ou avaria',
    badgeClass: 'bg-rose-100 text-rose-800 border-rose-300',
  },
};

function normalizeTextSimple(value?: string): string {
  return (value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

function isComputerType(equipmentType?: string): boolean {
  const norm = normalizeTextSimple(equipmentType);
  if (!norm) return false;
  if (norm.includes('tablet') || norm.includes('ipad') || norm.includes('projetor') || norm.includes('caixa')) {
    return false;
  }
  return (
    norm.includes('computador') ||
    norm.includes('notebook') ||
    norm.includes('chromebook') ||
    norm.includes('samsung') ||
    norm.includes('laptop') ||
    norm.includes('carrinho')
  );
}

function createDefaultEquipmentList(count: number = DEFAULT_TABLETS_COUNT): EquipmentItem[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `eq-tablet-${String(idx + 1).padStart(2, '0')}`,
    nome: `Tablet ${String(idx + 1).padStart(2, '0')}`,
    tipo: 'Tablet',
    patrimonio: '',
    condicao: 'em_uso',
  }));
}

function normalizeCondition(raw?: string): EquipmentCondition {
  if (raw === 'quebrado') return 'quebrado';
  if (raw === 'em_manutencao') return 'em_manutencao';
  return 'em_uso';
}

export const EquipmentInventoryManager: React.FC<EquipmentInventoryManagerProps> = ({
  schoolId: propSchoolId,
  classes,
  currentUser,
  activeAcademicYear,
  onInventoryUpdated,
}) => {
  const { isArchived } = useAcademicYear();
  const effectiveSchoolId = propSchoolId || storageService.getActiveSchoolId();
  const effectiveAcademicYear = normalizeAcademicYear(activeAcademicYear ?? getActiveAcademicYear());
  const userName = currentUser?.name || 'Administração';
  const canEdit = !isArchived;

  const [baseDeDados, setBaseDeDados] = useState<TabletsDatabase>(() => {
    const cached = lerCacheTablets(effectiveSchoolId, effectiveAcademicYear);
    if (cached && (Array.isArray(cached.equipamentos) || Array.isArray(cached.agendamentos))) {
      const equips =
        Array.isArray(cached.equipamentos) && cached.equipamentos.length > 0
          ? cached.equipamentos
          : createDefaultEquipmentList(cached.maxTablets || DEFAULT_TABLETS_COUNT);
      return {
        agendamentos: Array.isArray(cached.agendamentos) ? cached.agendamentos : [],
        horarios: Array.isArray(cached.horarios) ? cached.horarios : [],
        professores: Array.isArray(cached.professores) ? cached.professores : [],
        turmas: Array.isArray(cached.turmas) ? cached.turmas : [],
        feriados: Array.isArray(cached.feriados) ? cached.feriados : [],
        equipamentos: equips,
        maxTablets: cached.maxTablets,
        gradeEquipamentoMap: cached.gradeEquipamentoMap || {},
      };
    }
    const base =
      effectiveSchoolId === DEFAULT_SCHOOL_ID && effectiveAcademicYear === DEFAULT_ACADEMIC_YEAR
        ? (tabletsBaseline as unknown as TabletsDatabase)
        : {
            agendamentos: [],
            horarios: [],
            professores: [],
            turmas: [],
            feriados: [],
          };
    return {
      ...base,
      equipamentos:
        Array.isArray(base.equipamentos) && base.equipamentos.length > 0
          ? base.equipamentos
          : createDefaultEquipmentList(base.maxTablets || DEFAULT_TABLETS_COUNT),
    };
  });

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; type: 'success' | 'error' | '' }>({
    text: '',
    type: '',
  });

  const [selectedCatalogType, setSelectedCatalogType] = useState<string | null>(null);
  const [showNewTypeForm, setShowNewTypeForm] = useState(false);
  const [eqFilterCondition, setEqFilterCondition] = useState<string>('todas');
  const [eqSearch, setEqSearch] = useState('');

  // Form Novo Tipo / Novas Unidades
  const [newEqType, setNewEqType] = useState('Tablet');
  const [newEqCustomType, setNewEqCustomType] = useState('');
  const [newEqNamePrefix, setNewEqNamePrefix] = useState('Tablet');
  const [newEqPatrimonio, setNewEqPatrimonio] = useState('');
  const [newEqQty, setNewEqQty] = useState(1);
  const [newEqCondition, setNewEqCondition] = useState<EquipmentCondition>('em_uso');
  const [newEqObs, setNewEqObs] = useState('');

  // Edição inline de unidade
  const [editingEqId, setEditingEqId] = useState<string | null>(null);
  const [editingEqData, setEditingEqData] = useState<EquipmentItem | null>(null);

  // Rascunhos do Controle Rápido por Tipo
  const [quickDrafts, setQuickDrafts] = useState<
    Record<string, { total: number; emReparo: number; quebrado: number }>
  >({});

  const showMessage = (text: string, type: 'success' | 'error') => {
    setFeedback({ text, type });
    setTimeout(() => setFeedback({ text: '', type: '' }), 5000);
  };

  const loadInventory = async (forceRefresh = false) => {
    setLoading(true);
    try {
      const res = await carregarTabletsSeguro(classes, forceRefresh, effectiveAcademicYear);
      if (res?.data) {
        const equips =
          Array.isArray(res.data.equipamentos) && res.data.equipamentos.length > 0
            ? res.data.equipamentos
            : createDefaultEquipmentList(res.data.maxTablets || DEFAULT_TABLETS_COUNT);
        setBaseDeDados({
          agendamentos: Array.isArray(res.data.agendamentos) ? res.data.agendamentos : [],
          horarios: Array.isArray(res.data.horarios) ? res.data.horarios : [],
          professores: Array.isArray(res.data.professores) ? res.data.professores : [],
          turmas: Array.isArray(res.data.turmas) ? res.data.turmas : [],
          feriados: Array.isArray(res.data.feriados) ? res.data.feriados : [],
          equipamentos: equips,
          maxTablets: res.data.maxTablets,
          gradeEquipamentoMap: res.data.gradeEquipamentoMap || {},
        });
        onInventoryUpdated?.(equips.length);
      }
    } catch (err: any) {
      console.warn('[EquipmentInventoryManager] Erro ao carregar inventário:', err?.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadInventory(false);
    const onSynced = (ev: Event) => {
      const scope = (ev as CustomEvent)?.detail?.scope;
      if (scope === 'attendance') return;
      void loadInventory(false);
    };
    window.addEventListener('sigaescola-data-synced', onSynced);
    return () => window.removeEventListener('sigaescola-data-synced', onSynced);
  }, [effectiveSchoolId, effectiveAcademicYear]);

  const equipmentList = useMemo<EquipmentItem[]>(() => {
    if (Array.isArray(baseDeDados.equipamentos) && baseDeDados.equipamentos.length > 0) {
      return baseDeDados.equipamentos;
    }
    return createDefaultEquipmentList(baseDeDados.maxTablets || DEFAULT_TABLETS_COUNT);
  }, [baseDeDados.equipamentos, baseDeDados.maxTablets]);

  const equipmentTypes = useMemo<string[]>(() => {
    const types = new Set<string>();
    equipmentList.forEach(eq => {
      if (eq.tipo && eq.tipo.trim()) types.add(eq.tipo.trim());
    });
    if (types.size === 0) types.add('Tablet');
    return Array.from(types).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [equipmentList]);

  useEffect(() => {
    if (selectedCatalogType && !equipmentTypes.includes(selectedCatalogType)) {
      setSelectedCatalogType(null);
    }
  }, [equipmentTypes, selectedCatalogType]);

  const inventoryStats = useMemo(() => {
    const byCondition = { em_uso: 0, em_manutencao: 0, quebrado: 0 };
    const byType = new Map<
      string,
      { total: number; em_uso: number; em_manutencao: number; quebrado: number }
    >();

    for (const eq of equipmentList) {
      const cond = normalizeCondition(eq.condicao);
      byCondition[cond] += 1;

      const t = (eq.tipo || 'Tablet').trim();
      const entry = byType.get(t) || { total: 0, em_uso: 0, em_manutencao: 0, quebrado: 0 };
      entry.total += 1;
      entry[cond] += 1;
      byType.set(t, entry);
    }

    return {
      total: equipmentList.length,
      byCondition,
      byType,
    };
  }, [equipmentList]);

  useEffect(() => {
    setQuickDrafts(() => {
      const next: Record<string, { total: number; emReparo: number; quebrado: number }> = {};
      equipmentTypes.forEach(tipo => {
        const st = inventoryStats.byType.get(tipo);
        next[tipo] = {
          total: st?.total ?? 0,
          emReparo: st?.em_manutencao ?? 0,
          quebrado: st?.quebrado ?? 0,
        };
      });
      return next;
    });
  }, [equipmentTypes, inventoryStats]);

  const persistEquipamentos = async (
    nextList: EquipmentItem[],
    successMsg: string,
    auditDetail: string
  ) => {
    setSaving(true);
    try {
      const tabletsEmUso = nextList.filter(
        eq => eq.tipo.toLowerCase() === 'tablet' && normalizeCondition(eq.condicao) === 'em_uso'
      ).length;

      const updatedDb: TabletsDatabase = {
        ...baseDeDados,
        equipamentos: nextList,
        maxTablets: tabletsEmUso || baseDeDados.maxTablets || DEFAULT_TABLETS_COUNT,
      };
      setBaseDeDados(updatedDb);

      await salvarReservaTabletsSeguro(
        {
          action: 'salvar_config_tablets',
          equipamentos: nextList,
          maxTablets: updatedDb.maxTablets,
        },
        updatedDb,
        effectiveAcademicYear
      );

      registrarAuditoria(
        'ATUALIZOU_INVENTARIO_EQUIPAMENTOS',
        'system_manager',
        effectiveSchoolId,
        auditDetail
      );

      onInventoryUpdated?.(nextList.length);
      window.dispatchEvent(
        new CustomEvent('sigaescola-data-synced', { detail: { scope: 'tablets' } })
      );
      showMessage(successMsg, 'success');
    } catch (err: any) {
      showMessage(`Erro ao salvar inventário: ${err?.message || 'tente novamente.'}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleApplyQuickInventory = async (
    tipo: string,
    targetTotal: number,
    targetEmReparo: number,
    targetQuebrado: number
  ) => {
    if (!canEdit) return;
    const safeTotal = Math.max(0, Math.min(200, Math.round(Number(targetTotal) || 0)));
    const safeReparo = Math.max(0, Math.min(safeTotal, Math.round(Number(targetEmReparo) || 0)));
    const safeQuebrado = Math.max(
      0,
      Math.min(safeTotal - safeReparo, Math.round(Number(targetQuebrado) || 0))
    );
    const safeEmUso = Math.max(0, safeTotal - safeReparo - safeQuebrado);
    const nowIso = new Date().toISOString();

    const normTipo = tipo.trim().toLowerCase();
    const otherItems = equipmentList.filter(eq => (eq.tipo || '').trim().toLowerCase() !== normTipo);
    const currentItems = equipmentList.filter(eq => (eq.tipo || '').trim().toLowerCase() === normTipo);

    let pool: EquipmentItem[] = [...currentItems];
    if (safeTotal > pool.length) {
      const toAdd = safeTotal - pool.length;
      for (let i = 0; i < toAdd; i++) {
        const seq = pool.length + 1;
        pool.push({
          id: `eq-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 5)}`,
          nome: `${tipo} ${String(seq).padStart(2, '0')}`,
          tipo,
          patrimonio: '',
          condicao: 'em_uso',
          atualizadoEm: nowIso,
          atualizadoPor: userName,
        });
      }
    } else if (safeTotal < pool.length) {
      pool = pool.slice(0, safeTotal);
    }

    // Reatribui exatamente as quantidades dos 3 status padronizados preservando patrimônio/observações
    const orderedPool = [
      ...pool.filter(e => normalizeCondition(e.condicao) === 'em_uso'),
      ...pool.filter(e => normalizeCondition(e.condicao) === 'em_manutencao'),
      ...pool.filter(e => normalizeCondition(e.condicao) === 'quebrado'),
    ];

    const reassigned = orderedPool.map((item, idx) => {
      let nextCond: EquipmentCondition = 'em_uso';
      if (idx < safeEmUso) {
        nextCond = 'em_uso';
      } else if (idx < safeEmUso + safeReparo) {
        nextCond = 'em_manutencao';
      } else {
        nextCond = 'quebrado';
      }
      if (normalizeCondition(item.condicao) === nextCond) return item;
      return {
        ...item,
        condicao: nextCond,
        atualizadoEm: nowIso,
        atualizadoPor: userName,
      };
    });

    const nextList = [...otherItems, ...reassigned];
    await persistEquipamentos(
      nextList,
      `Inventário de "${tipo}" atualizado: ${safeEmUso} Em uso, ${safeReparo} Em reparo, ${safeQuebrado} Quebrado/Avariado.`,
      `Ajuste rápido de inventário "${tipo}" (Total: ${safeTotal} | Em uso: ${safeEmUso} | Em reparo: ${safeReparo} | Quebrado/Avariado: ${safeQuebrado}).`
    );
  };

  const handleAddEquipamento = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit) return;

    const tipoFinal = newEqType === '__OUTRO__' ? newEqCustomType.trim() : newEqType.trim();
    if (!tipoFinal) {
      showMessage('Informe o tipo do equipamento.', 'error');
      return;
    }

    const prefixo = newEqNamePrefix.trim() || tipoFinal;
    const qty = Math.max(1, Math.min(50, Number(newEqQty) || 1));
    const nowIso = new Date().toISOString();

    const existingSameType = equipmentList.filter(
      eq => eq.tipo.trim().toLowerCase() === tipoFinal.toLowerCase()
    ).length;

    const novos: EquipmentItem[] = Array.from({ length: qty }, (_, idx) => {
      const seqNum = existingSameType + idx + 1;
      const nomeItem =
        qty === 1 && newEqNamePrefix.trim()
          ? /\d/.test(prefixo)
            ? prefixo
            : `${prefixo} ${String(seqNum).padStart(2, '0')}`
          : `${prefixo} ${String(seqNum).padStart(2, '0')}`;
      return {
        id: `eq-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 5)}`,
        nome: nomeItem,
        tipo: tipoFinal,
        patrimonio: qty === 1 ? newEqPatrimonio.trim() : '',
        condicao: newEqCondition,
        observacao: newEqObs.trim() || undefined,
        atualizadoEm: nowIso,
        atualizadoPor: userName,
      };
    });

    const nextList = [...equipmentList, ...novos];
    await persistEquipamentos(
      nextList,
      `${qty} equipamento(s) "${tipoFinal}" cadastrado(s) como "${EQUIPMENT_STATUS_META[newEqCondition].label}".`,
      `Cadastrou ${qty} unidade(s) do tipo "${tipoFinal}" com status "${EQUIPMENT_STATUS_META[newEqCondition].label}".`
    );

    setNewEqPatrimonio('');
    setNewEqObs('');
    setNewEqQty(1);
    if (newEqType === '__OUTRO__') {
      setNewEqType(tipoFinal);
      setNewEqCustomType('');
    }
    if (showNewTypeForm) {
      setShowNewTypeForm(false);
    }
  };

  const handleUpdateCondition = async (itemId: string, novaCondicao: EquipmentCondition) => {
    if (!canEdit) return;
    const nowIso = new Date().toISOString();
    const target = equipmentList.find(eq => eq.id === itemId);
    const nextList = equipmentList.map(eq =>
      eq.id === itemId
        ? { ...eq, condicao: novaCondicao, atualizadoEm: nowIso, atualizadoPor: userName }
        : eq
    );
    await persistEquipamentos(
      nextList,
      `Status de "${target?.nome || 'Equipamento'}" alterado para "${EQUIPMENT_STATUS_META[novaCondicao].label}".`,
      `Alterou status de "${target?.nome || itemId}" (${target?.tipo || 'Equipamento'}) para "${EQUIPMENT_STATUS_META[novaCondicao].label}".`
    );
  };

  const handleSaveEditedEquipment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || !editingEqData) return;
    const nowIso = new Date().toISOString();
    const nextList = equipmentList.map(eq =>
      eq.id === editingEqData.id
        ? { ...editingEqData, atualizadoEm: nowIso, atualizadoPor: userName }
        : eq
    );
    const savedName = editingEqData.nome;
    setEditingEqId(null);
    setEditingEqData(null);
    await persistEquipamentos(
      nextList,
      `Equipamento "${savedName}" atualizado.`,
      `Editou dados patrimoniais de "${savedName}" (${editingEqData.tipo}).`
    );
  };

  const handleDeleteEquipment = async (itemId: string) => {
    if (!canEdit) return;
    const target = equipmentList.find(eq => eq.id === itemId);
    const nextList = equipmentList.filter(eq => eq.id !== itemId);
    await persistEquipamentos(
      nextList,
      `Equipamento "${target?.nome || 'Item'}" removido do inventário.`,
      `Excluiu equipamento "${target?.nome || itemId}" (${target?.tipo || 'Equipamento'}) do inventário central.`
    );
  };

  const openEquipmentTypeCard = (tipo: string) => {
    setSelectedCatalogType(tipo);
    setShowNewTypeForm(false);
    setEqFilterCondition('todas');
    setEqSearch('');
    setNewEqType(tipo);
    setNewEqCustomType('');
    setNewEqNamePrefix(tipo);
    setNewEqCondition('em_uso');
    setNewEqQty(1);
    setNewEqPatrimonio('');
    setNewEqObs('');
    setEditingEqId(null);
    setEditingEqData(null);
  };

  const openNewEquipmentTypeForm = () => {
    const firstUnused = SUGGESTED_EQUIPMENT_TYPES.find(
      t => !equipmentTypes.some(et => et.toLowerCase() === t.toLowerCase())
    );
    if (firstUnused) {
      setNewEqType(firstUnused);
      setNewEqCustomType('');
      setNewEqNamePrefix(firstUnused);
    } else {
      setNewEqType('__OUTRO__');
      setNewEqCustomType('');
      setNewEqNamePrefix('');
    }
    setNewEqCondition('em_uso');
    setNewEqQty(1);
    setNewEqPatrimonio('');
    setNewEqObs('');
    setShowNewTypeForm(true);
  };

  const filteredEquipments = useMemo(() => {
    if (!selectedCatalogType) return [];
    const q = eqSearch.trim().toLowerCase();
    return equipmentList.filter(eq => {
      if ((eq.tipo || '').trim() !== selectedCatalogType) return false;
      const cond = normalizeCondition(eq.condicao);
      if (eqFilterCondition !== 'todas' && cond !== eqFilterCondition) return false;
      if (q) {
        const match =
          eq.nome.toLowerCase().includes(q) ||
          eq.tipo.toLowerCase().includes(q) ||
          (eq.patrimonio || '').toLowerCase().includes(q) ||
          (eq.observacao || '').toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [selectedCatalogType, equipmentList, eqFilterCondition, eqSearch]);

  const getEquipmentTypeVisual = (tipo: string, index: number) => {
    const norm = normalizeTextSimple(tipo);
    const tones = [
      {
        iconBox:
          'bg-sky-50/90 border-sky-100 text-sky-600 group-hover:bg-sky-600 group-hover:border-sky-600 group-hover:text-white',
        ctaText: 'text-sky-700',
        hoverBorder: 'hover:border-sky-300',
        headerIcon: 'bg-sky-50 text-sky-600',
      },
      {
        iconBox:
          'bg-indigo-50/90 border-indigo-100 text-indigo-600 group-hover:bg-indigo-600 group-hover:border-indigo-600 group-hover:text-white',
        ctaText: 'text-indigo-600',
        hoverBorder: 'hover:border-indigo-300',
        headerIcon: 'bg-indigo-50 text-indigo-600',
      },
      {
        iconBox:
          'bg-emerald-50/90 border-emerald-100 text-emerald-600 group-hover:bg-emerald-600 group-hover:border-emerald-600 group-hover:text-white',
        ctaText: 'text-emerald-700',
        hoverBorder: 'hover:border-emerald-300',
        headerIcon: 'bg-emerald-50 text-emerald-600',
      },
      {
        iconBox:
          'bg-amber-50/90 border-amber-100 text-amber-600 group-hover:bg-amber-600 group-hover:border-amber-600 group-hover:text-white',
        ctaText: 'text-amber-700',
        hoverBorder: 'hover:border-amber-300',
        headerIcon: 'bg-amber-50 text-amber-700',
      },
      {
        iconBox:
          'bg-purple-50/90 border-purple-100 text-purple-600 group-hover:bg-purple-600 group-hover:border-purple-600 group-hover:text-white',
        ctaText: 'text-purple-700',
        hoverBorder: 'hover:border-purple-300',
        headerIcon: 'bg-purple-50 text-purple-700',
      },
      {
        iconBox:
          'bg-teal-50/90 border-teal-100 text-teal-600 group-hover:bg-teal-600 group-hover:border-teal-600 group-hover:text-white',
        ctaText: 'text-teal-700',
        hoverBorder: 'hover:border-teal-300',
        headerIcon: 'bg-teal-50 text-teal-700',
      },
    ];

    let iconEl: React.ReactNode = <Package className="w-5 h-5" />;
    if (norm.includes('tablet') || norm.includes('ipad')) {
      iconEl = <Tablet className="w-5 h-5" />;
    } else if (isComputerType(tipo)) {
      iconEl = <Laptop className="w-5 h-5" />;
    } else if (norm.includes('projetor') || norm.includes('data show') || norm.includes('lousa') || norm.includes('tv')) {
      iconEl = <Monitor className="w-5 h-5" />;
    }

    return {
      icon: iconEl,
      tone: tones[index % tones.length],
    };
  };

  return (
    <div className="space-y-5">
      {/* Cabeçalho Consolidado do Inventário Central */}
      <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Laptop className="w-5 h-5 text-sky-600" />
              <h2 className="text-base font-black text-slate-900">
                Inventário Central de Equipamentos
              </h2>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Cadastro patrimonial e controle de status. Turmas, horários de aula e feriados são lidos automaticamente da Base Central (Turmas &amp; Alunos e Grade &amp; Calendário).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadInventory(true)}
              className="px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Atualizar</span>
            </button>

            {canEdit && !selectedCatalogType && (
              <button
                type="button"
                onClick={() =>
                  showNewTypeForm ? setShowNewTypeForm(false) : openNewEquipmentTypeForm()
                }
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-xs transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                {showNewTypeForm ? <X className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
                <span>{showNewTypeForm ? 'Fechar Cadastro' : 'Novo Tipo'}</span>
              </button>
            )}
          </div>
        </div>

        {/* KPIs Globais dos 3 Status Padronizados */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5">
            <span className="text-[11px] font-bold text-slate-500 uppercase">Total Cadastrado</span>
            <div className="text-2xl font-black text-slate-900 mt-0.5 tabular-nums">
              {inventoryStats.total}
            </div>
            <span className="text-[11px] text-slate-500">
              {equipmentTypes.length} {equipmentTypes.length === 1 ? 'tipo' : 'tipos'}
            </span>
          </div>

          <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3.5">
            <span className="text-[11px] font-bold text-emerald-800 uppercase">1. Em uso</span>
            <div className="text-2xl font-black text-emerald-900 mt-0.5 tabular-nums">
              {inventoryStats.byCondition.em_uso}
            </div>
            <span className="text-[11px] text-emerald-700">Disponíveis para reserva</span>
          </div>

          <div className="bg-amber-50 border border-amber-200 rounded-xl p-3.5">
            <span className="text-[11px] font-bold text-amber-800 uppercase">2. Em reparo</span>
            <div className="text-2xl font-black text-amber-900 mt-0.5 tabular-nums">
              {inventoryStats.byCondition.em_manutencao}
            </div>
            <span className="text-[11px] text-amber-700">Em manutenção / assistência</span>
          </div>

          <div className="bg-rose-50 border border-rose-200 rounded-xl p-3.5">
            <span className="text-[11px] font-bold text-rose-800 uppercase">
              3. Quebrado/Avariado
            </span>
            <div className="text-2xl font-black text-rose-900 mt-0.5 tabular-nums">
              {inventoryStats.byCondition.quebrado}
            </div>
            <span className="text-[11px] text-rose-700">Indisponíveis / avariados</span>
          </div>
        </div>
      </div>

      {/* Feedback Toast */}
      {feedback.text && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-bold flex items-center justify-between gap-3 animate-in fade-in ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback({ text: '', type: '' })}
            className="cursor-pointer font-bold"
          >
            ✕
          </button>
        </div>
      )}

      {/* VISÃO GERAL: TODOS OS TIPOS */}
      {!selectedCatalogType && (
        <div className="space-y-5">
          {/* Formulário de Cadastro de Novo Tipo */}
          {canEdit && showNewTypeForm && (
            <form
              onSubmit={handleAddEquipamento}
              className="bg-white rounded-2xl border-2 border-indigo-200 p-5 shadow-xs space-y-4 animate-in fade-in"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-black text-slate-900 flex items-center gap-2">
                    <Plus className="w-4 h-4 text-indigo-600" />
                    <span>Cadastrar Novo Tipo de Equipamento</span>
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Crie um tipo e suas unidades iniciais para liberar o agendamento na Grade Semanal.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowNewTypeForm(false)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer"
                  aria-label="Fechar formulário"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-slate-600 block mb-1">
                    Tipo de Equipamento *
                  </label>
                  <select
                    value={newEqType}
                    onChange={e => {
                      setNewEqType(e.target.value);
                      if (e.target.value !== '__OUTRO__') {
                        setNewEqNamePrefix(e.target.value);
                      } else {
                        setNewEqNamePrefix(newEqCustomType);
                      }
                    }}
                    className="w-full text-xs px-2.5 py-2 border border-slate-300 rounded-lg bg-white font-semibold text-slate-800"
                  >
                    {Array.from(new Set([...SUGGESTED_EQUIPMENT_TYPES, ...equipmentTypes])).map(t => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                    <option value="__OUTRO__">+ Outro Tipo (Digitar)</option>
                  </select>
                </div>

                {newEqType === '__OUTRO__' && (
                  <div>
                    <label className="text-[11px] font-bold text-slate-600 block mb-1">
                      Nome do Novo Tipo *
                    </label>
                    <input
                      type="text"
                      required
                      value={newEqCustomType}
                      onChange={e => {
                        setNewEqCustomType(e.target.value);
                        setNewEqNamePrefix(e.target.value);
                      }}
                      placeholder="Ex: Lousa Digital"
                      className="w-full text-xs px-2.5 py-2 border border-indigo-300 rounded-lg bg-white font-semibold"
                    />
                  </div>
                )}

                <div>
                  <label className="text-[11px] font-bold text-slate-600 block mb-1">
                    Identificação *
                  </label>
                  <input
                    type="text"
                    required
                    value={newEqNamePrefix}
                    onChange={e => setNewEqNamePrefix(e.target.value)}
                    placeholder="Ex: Notebook Sala 1"
                    className="w-full text-xs px-2.5 py-2 border border-slate-300 rounded-lg bg-white font-medium"
                  />
                </div>

                <div>
                  <label className="text-[11px] font-bold text-slate-600 block mb-1">Status *</label>
                  <select
                    value={newEqCondition}
                    onChange={e => setNewEqCondition(e.target.value as EquipmentCondition)}
                    className="w-full text-xs px-2.5 py-2 border border-slate-300 rounded-lg bg-white font-bold text-slate-800"
                  >
                    <option value="em_uso">Em uso</option>
                    <option value="em_manutencao">Em reparo</option>
                    <option value="quebrado">Quebrado/Avariado</option>
                  </select>
                </div>

                <div>
                  <label className="text-[11px] font-bold text-slate-600 block mb-1">Quantidade</label>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={newEqQty}
                    onChange={e => setNewEqQty(Math.max(1, Math.min(50, Number(e.target.value) || 1)))}
                    className="w-full text-xs px-2.5 py-2 border border-slate-300 rounded-lg bg-white font-bold"
                  />
                </div>

                <div>
                  <label className="text-[11px] font-bold text-slate-600 block mb-1">Patrimônio</label>
                  <input
                    type="text"
                    value={newEqPatrimonio}
                    onChange={e => setNewEqPatrimonio(e.target.value)}
                    disabled={newEqQty > 1}
                    placeholder={newEqQty > 1 ? 'Individual apenas' : 'Ex: PAT-0042'}
                    className="w-full text-xs px-2.5 py-2 border border-slate-300 rounded-lg bg-white disabled:bg-slate-100"
                  />
                </div>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                <input
                  type="text"
                  value={newEqObs}
                  onChange={e => setNewEqObs(e.target.value)}
                  placeholder="Observação (opcional)..."
                  className="flex-1 text-xs px-3 py-2 border border-slate-300 rounded-lg bg-white"
                />
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-lg shadow-xs transition-colors cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{saving ? 'Salvando...' : 'Criar e Cadastrar'}</span>
                </button>
              </div>
            </form>
          )}

          {/* Controle Rápido por Tipo */}
          {canEdit && (
            <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
              <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <SlidersHorizontal className="w-4 h-4 text-indigo-600 shrink-0" />
                  <div>
                    <h3 className="text-xs font-black text-slate-900 uppercase tracking-wide">
                      Ajuste Rápido de Quantidades por Status
                    </h3>
                    <p className="text-[11px] text-slate-500">
                      Atualize o total e as unidades em reparo ou quebradas/avariadas; o saldo livre (&quot;Em uso&quot;) alimenta automaticamente a Grade Semanal.
                    </p>
                  </div>
                </div>
              </div>

              <div className="p-4 space-y-3">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-[10px] font-bold uppercase text-slate-500">
                        <th className="py-2 pr-3">Tipo de Recurso</th>
                        <th className="py-2 px-2 w-24">Total</th>
                        <th className="py-2 px-2 w-28">Em reparo</th>
                        <th className="py-2 px-2 w-36">Quebrado/Avariado</th>
                        <th className="py-2 px-2 w-28">Em uso</th>
                        <th className="py-2 pl-2 text-right w-24">Ação</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {equipmentTypes.map(tipo => {
                        const st = inventoryStats.byType.get(tipo) || {
                          total: 0,
                          em_uso: 0,
                          em_manutencao: 0,
                          quebrado: 0,
                        };
                        const draft = quickDrafts[tipo] || {
                          total: st.total,
                          emReparo: st.em_manutencao,
                          quebrado: st.quebrado,
                        };
                        const draftEmUso = Math.max(0, draft.total - draft.emReparo - draft.quebrado);
                        const hasChanges =
                          draft.total !== st.total ||
                          draft.emReparo !== st.em_manutencao ||
                          draft.quebrado !== st.quebrado;

                        return (
                          <tr key={`qinv-${tipo}`} className="hover:bg-slate-50/70">
                            <td className="py-2.5 pr-3 font-bold text-slate-900">{tipo}</td>
                            <td className="py-2.5 px-2">
                              <input
                                type="number"
                                min={0}
                                max={200}
                                value={draft.total}
                                onChange={e => {
                                  const nextTot = Math.max(0, Math.min(200, Number(e.target.value) || 0));
                                  const nextRep = Math.min(nextTot, draft.emReparo);
                                  const nextQueb = Math.min(nextTot - nextRep, draft.quebrado);
                                  setQuickDrafts(prev => ({
                                    ...prev,
                                    [tipo]: { total: nextTot, emReparo: nextRep, quebrado: nextQueb },
                                  }));
                                }}
                                className="w-20 px-2 py-1 text-xs font-bold border border-slate-300 rounded-lg bg-white text-slate-900 tabular-nums"
                              />
                            </td>
                            <td className="py-2.5 px-2">
                              <input
                                type="number"
                                min={0}
                                max={draft.total}
                                value={draft.emReparo}
                                onChange={e => {
                                  const nextRep = Math.max(
                                    0,
                                    Math.min(draft.total, Number(e.target.value) || 0)
                                  );
                                  const nextQueb = Math.min(draft.total - nextRep, draft.quebrado);
                                  setQuickDrafts(prev => ({
                                    ...prev,
                                    [tipo]: { total: draft.total, emReparo: nextRep, quebrado: nextQueb },
                                  }));
                                }}
                                className="w-20 px-2 py-1 text-xs font-bold border border-amber-300 rounded-lg bg-amber-50/50 text-amber-950 tabular-nums"
                              />
                            </td>
                            <td className="py-2.5 px-2">
                              <input
                                type="number"
                                min={0}
                                max={Math.max(0, draft.total - draft.emReparo)}
                                value={draft.quebrado}
                                onChange={e => {
                                  const maxQueb = Math.max(0, draft.total - draft.emReparo);
                                  const nextQueb = Math.max(
                                    0,
                                    Math.min(maxQueb, Number(e.target.value) || 0)
                                  );
                                  setQuickDrafts(prev => ({
                                    ...prev,
                                    [tipo]: {
                                      total: draft.total,
                                      emReparo: draft.emReparo,
                                      quebrado: nextQueb,
                                    },
                                  }));
                                }}
                                className="w-20 px-2 py-1 text-xs font-bold border border-rose-300 rounded-lg bg-rose-50/50 text-rose-950 tabular-nums"
                              />
                            </td>
                            <td className="py-2.5 px-2">
                              <span
                                className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-extrabold border tabular-nums ${
                                  draftEmUso > 0
                                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                    : 'bg-rose-50 text-rose-800 border-rose-200'
                                }`}
                              >
                                {draftEmUso} livre(s)
                              </span>
                            </td>
                            <td className="py-2.5 pl-2 text-right">
                              <button
                                type="button"
                                disabled={!hasChanges || saving}
                                onClick={() =>
                                  handleApplyQuickInventory(
                                    tipo,
                                    draft.total,
                                    draft.emReparo,
                                    draft.quebrado
                                  )
                                }
                                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                              >
                                Aplicar
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {QUICK_INVENTORY_PRESETS.some(
                  p => !equipmentTypes.some(et => et.toLowerCase() === p.tipo.toLowerCase())
                ) && (
                  <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-2">
                    <span className="text-[11px] font-bold text-slate-500">
                      Adicionar recurso padrão:
                    </span>
                    {QUICK_INVENTORY_PRESETS.filter(
                      p => !equipmentTypes.some(et => et.toLowerCase() === p.tipo.toLowerCase())
                    ).map(preset => (
                      <button
                        key={preset.tipo}
                        type="button"
                        disabled={saving}
                        onClick={() =>
                          handleApplyQuickInventory(
                            preset.tipo,
                            preset.total,
                            preset.emReparo,
                            preset.quebrado
                          )
                        }
                        className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-indigo-50 text-slate-700 hover:text-indigo-800 border border-slate-200 hover:border-indigo-200 text-[11px] font-bold transition-colors cursor-pointer inline-flex items-center gap-1 disabled:opacity-50"
                      >
                        <Plus className="w-3 h-3" />
                        <span>
                          {preset.tipo} ({preset.total} un.)
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Grid de Cards por Tipo */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-5">
            {equipmentTypes.map((tipo, idx) => {
              const st = inventoryStats.byType.get(tipo) || {
                total: 0,
                em_uso: 0,
                em_manutencao: 0,
                quebrado: 0,
              };
              const visual = getEquipmentTypeVisual(tipo, idx);

              return (
                <button
                  key={tipo}
                  type="button"
                  onClick={() => openEquipmentTypeCard(tipo)}
                  className={`group bg-white rounded-2xl border border-slate-200/90 p-6 min-h-[220px] text-left shadow-2xs transition-all duration-150 hover:shadow-md ${visual.tone.hoverBorder} hover:-translate-y-0.5 cursor-pointer flex flex-col justify-between focus-visible:outline-2 focus-visible:outline-indigo-600`}
                >
                  <div className="w-full">
                    <div className="flex items-start justify-between gap-3 w-full">
                      <span
                        className={`w-11 h-11 rounded-xl border flex items-center justify-center shrink-0 transition-colors ${visual.tone.iconBox}`}
                      >
                        {visual.icon}
                      </span>
                      <span className="px-2.5 py-0.5 rounded-lg border border-slate-200/80 bg-slate-100 text-slate-700 text-[11px] font-bold tabular-nums whitespace-nowrap">
                        {st.total} {st.total === 1 ? 'unidade' : 'unidades'}
                      </span>
                    </div>

                    <h3 className="text-base font-bold text-slate-900 mt-5 leading-snug">{tipo}</h3>

                    <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
                      Gerenciar patrimônio e status individual de {tipo}.
                    </p>

                    <div className="flex flex-wrap items-center gap-2 mt-4 text-[11px] font-bold tabular-nums">
                      <span className="text-emerald-700">Em uso: {st.em_uso}</span>
                      <span className="text-slate-300">·</span>
                      <span className="text-amber-700">Em reparo: {st.em_manutencao}</span>
                      <span className="text-slate-300">·</span>
                      <span className="text-rose-600">Quebrado/Avariado: {st.quebrado}</span>
                    </div>
                  </div>

                  <div
                    className={`mt-5 pt-4 border-t border-slate-100/90 flex items-center justify-between gap-2 w-full text-xs font-bold ${visual.tone.ctaText}`}
                  >
                    <span>Gerenciar {tipo}</span>
                    <ArrowRight className="w-4 h-4 shrink-0 transition-transform group-hover:translate-x-1" />
                  </div>
                </button>
              );
            })}

            {canEdit && !showNewTypeForm && (
              <button
                type="button"
                onClick={openNewEquipmentTypeForm}
                className="group bg-slate-50/70 hover:bg-white rounded-2xl border-2 border-dashed border-slate-300 hover:border-indigo-400 p-6 min-h-[220px] text-left transition-all duration-150 cursor-pointer flex flex-col justify-between"
              >
                <div className="w-full">
                  <span className="w-11 h-11 rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-600 group-hover:bg-indigo-600 group-hover:text-white flex items-center justify-center shrink-0 transition-colors">
                    <Plus className="w-5 h-5" />
                  </span>

                  <h3 className="text-base font-bold text-slate-900 mt-5 leading-snug group-hover:text-indigo-700 transition-colors">
                    Cadastrar Novo Tipo
                  </h3>

                  <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
                    Adicione Notebooks, Chromebooks, Projetores ou outro recurso escolar.
                  </p>
                </div>

                <div className="mt-5 pt-4 border-t border-slate-200/70 flex items-center justify-between gap-2 w-full text-xs font-bold text-indigo-600">
                  <span>Adicionar Novo Tipo</span>
                  <ArrowRight className="w-4 h-4 shrink-0 transition-transform group-hover:translate-x-1" />
                </div>
              </button>
            )}
          </div>
        </div>
      )}

      {/* DETALHE DO TIPO SELECIONADO */}
      {selectedCatalogType && (() => {
        const typeIndex = Math.max(0, equipmentTypes.indexOf(selectedCatalogType));
        const typeVisual = getEquipmentTypeVisual(selectedCatalogType, typeIndex);
        const typeStats = inventoryStats.byType.get(selectedCatalogType) || {
          total: 0,
          em_uso: 0,
          em_manutencao: 0,
          quebrado: 0,
        };

        return (
          <div className="space-y-5">
            <div className="bg-white rounded-xl border border-slate-200 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-2.5 min-w-0">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedCatalogType(null);
                    setEditingEqId(null);
                    setEditingEqData(null);
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-slate-700 bg-slate-50 hover:bg-indigo-50 hover:text-indigo-700 border border-slate-200 hover:border-indigo-200 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Todos os Tipos</span>
                </button>
                <span className="h-5 w-px bg-slate-200 shrink-0 hidden sm:inline-block" aria-hidden="true" />
                <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${typeVisual.tone.headerIcon}`}>
                  {typeVisual.icon}
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm sm:text-base font-bold text-slate-900 leading-tight truncate">
                    {selectedCatalogType}
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Patrimônio e status individual das unidades
                  </p>
                </div>
              </div>

              <span className="text-xs font-bold text-slate-600 tabular-nums px-2.5 py-1 rounded-lg bg-slate-100 border border-slate-200/80">
                {typeStats.total} {typeStats.total === 1 ? 'unidade' : 'unidades'}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
                <span className="text-[11px] font-bold text-slate-500 uppercase">
                  Total ({selectedCatalogType})
                </span>
                <div className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
                  {typeStats.total}
                </div>
                <span className="text-[11px] text-slate-500">Unidades no inventário</span>
              </div>

              <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 shadow-xs">
                <span className="text-[11px] font-bold text-emerald-800 uppercase">Em uso</span>
                <div className="text-2xl font-black text-emerald-900 mt-1 tabular-nums">
                  {typeStats.em_uso}
                </div>
                <span className="text-[11px] text-emerald-700">Liberados para agendamento</span>
              </div>

              <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 shadow-xs">
                <span className="text-[11px] font-bold text-amber-800 uppercase">Em reparo</span>
                <div className="text-2xl font-black text-amber-900 mt-1 tabular-nums">
                  {typeStats.em_manutencao}
                </div>
                <span className="text-[11px] text-amber-700">Em manutenção / assistência</span>
              </div>

              <div className="bg-rose-50 border border-rose-200 rounded-xl p-4 shadow-xs">
                <span className="text-[11px] font-bold text-rose-800 uppercase">
                  Quebrado/Avariado
                </span>
                <div className="text-2xl font-black text-rose-900 mt-1 tabular-nums">
                  {typeStats.quebrado}
                </div>
                <span className="text-[11px] text-rose-700">Indisponíveis por avaria</span>
              </div>
            </div>

            {canEdit ? (
              <form
                onSubmit={handleAddEquipamento}
                className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4"
              >
                <div>
                  <h4 className="text-sm font-black text-slate-900 flex items-center gap-2">
                    <Plus className="w-4 h-4 text-indigo-600" />
                    <span>Adicionar Unidades de {selectedCatalogType}</span>
                  </h4>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Inclua unidades individuais ou em lote definindo identificação, patrimônio e status inicial.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div>
                    <label className="text-[11px] font-bold text-slate-600 block mb-1">
                      Identificação / Prefixo *
                    </label>
                    <input
                      type="text"
                      required
                      value={newEqNamePrefix}
                      onChange={e => setNewEqNamePrefix(e.target.value)}
                      placeholder={`Ex: ${selectedCatalogType}`}
                      className="w-full text-xs px-2.5 py-2 border border-slate-300 rounded-lg bg-white font-medium"
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-600 block mb-1">
                      Status *
                    </label>
                    <select
                      value={newEqCondition}
                      onChange={e => setNewEqCondition(e.target.value as EquipmentCondition)}
                      className="w-full text-xs px-2.5 py-2 border border-slate-300 rounded-lg bg-white font-bold text-slate-800"
                    >
                      <option value="em_uso">Em uso</option>
                      <option value="em_manutencao">Em reparo</option>
                      <option value="quebrado">Quebrado/Avariado</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-600 block mb-1">
                      Quantidade
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={50}
                      value={newEqQty}
                      onChange={e => setNewEqQty(Math.max(1, Math.min(50, Number(e.target.value) || 1)))}
                      className="w-full text-xs px-2.5 py-2 border border-slate-300 rounded-lg bg-white font-bold"
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-600 block mb-1">
                      Patrimônio (Opcional)
                    </label>
                    <input
                      type="text"
                      value={newEqPatrimonio}
                      onChange={e => setNewEqPatrimonio(e.target.value)}
                      disabled={newEqQty > 1}
                      placeholder={newEqQty > 1 ? 'Individual apenas' : 'Ex: PAT-0042'}
                      className="w-full text-xs px-2.5 py-2 border border-slate-300 rounded-lg bg-white disabled:bg-slate-100"
                    />
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                  <input
                    type="text"
                    value={newEqObs}
                    onChange={e => setNewEqObs(e.target.value)}
                    placeholder="Observação (opcional)..."
                    className="flex-1 text-xs px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  />
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-lg shadow-xs transition-colors cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{saving ? 'Salvando...' : `Cadastrar ${selectedCatalogType}`}</span>
                  </button>
                </div>
              </form>
            ) : (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 text-xs text-slate-600 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>Ano arquivado em modo consulta — edição do inventário bloqueada.</span>
              </div>
            )}

            {/* Tabela de Unidades */}
            <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
              <div className="p-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={eqSearch}
                      onChange={e => setEqSearch(e.target.value)}
                      placeholder="Buscar nome, patrimônio ou obs..."
                      className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white w-56"
                    />
                  </div>

                  <select
                    value={eqFilterCondition}
                    onChange={e => setEqFilterCondition(e.target.value)}
                    className="text-xs px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white font-semibold text-slate-700"
                  >
                    <option value="todas">Todos os Status</option>
                    <option value="em_uso">Em uso</option>
                    <option value="em_manutencao">Em reparo</option>
                    <option value="quebrado">Quebrado/Avariado</option>
                  </select>
                </div>

                <span className="text-[11px] font-bold text-slate-500 tabular-nums">
                  Exibindo {filteredEquipments.length} de {typeStats.total} ({selectedCatalogType})
                </span>
              </div>

              <div className="overflow-x-auto max-h-[520px] overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase text-[10px] font-bold sticky top-0 z-10">
                    <tr>
                      <th className="py-3 px-4">Equipamento</th>
                      <th className="py-3 px-3">Patrimônio</th>
                      <th className="py-3 px-3">Status</th>
                      <th className="py-3 px-3">Observação</th>
                      {canEdit && <th className="py-3 px-4 text-right">Ações</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredEquipments.map(eq => {
                      const isEditing = editingEqId === eq.id && editingEqData;
                      const normCond = normalizeCondition(eq.condicao);
                      const statusMeta = EQUIPMENT_STATUS_META[normCond];

                      return (
                        <tr key={eq.id} className="hover:bg-slate-50/80 transition-colors">
                          <td className="py-2.5 px-4 font-bold text-slate-900">
                            {isEditing ? (
                              <input
                                type="text"
                                value={editingEqData.nome}
                                onChange={e =>
                                  setEditingEqData({ ...editingEqData, nome: e.target.value })
                                }
                                className="px-2 py-1 text-xs border border-indigo-300 rounded bg-white w-40"
                              />
                            ) : (
                              eq.nome
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-slate-600">
                            {isEditing ? (
                              <input
                                type="text"
                                value={editingEqData.patrimonio || ''}
                                onChange={e =>
                                  setEditingEqData({ ...editingEqData, patrimonio: e.target.value })
                                }
                                className="px-2 py-1 text-xs border border-indigo-300 rounded bg-white w-28"
                              />
                            ) : (
                              eq.patrimonio || '—'
                            )}
                          </td>
                          <td className="py-2.5 px-3">
                            {canEdit ? (
                              <select
                                value={normCond}
                                disabled={saving}
                                onChange={e =>
                                  handleUpdateCondition(eq.id, e.target.value as EquipmentCondition)
                                }
                                className={`text-[11px] font-bold px-2.5 py-1 rounded-lg border cursor-pointer ${statusMeta.badgeClass}`}
                              >
                                <option value="em_uso">Em uso</option>
                                <option value="em_manutencao">Em reparo</option>
                                <option value="quebrado">Quebrado/Avariado</option>
                              </select>
                            ) : (
                              <span
                                className={`inline-block text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${statusMeta.badgeClass}`}
                              >
                                {statusMeta.label}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-slate-600">
                            {isEditing ? (
                              <input
                                type="text"
                                value={editingEqData.observacao || ''}
                                onChange={e =>
                                  setEditingEqData({ ...editingEqData, observacao: e.target.value })
                                }
                                placeholder="Observação..."
                                className="px-2 py-1 text-xs border border-indigo-300 rounded bg-white w-full"
                              />
                            ) : (
                              eq.observacao || '—'
                            )}
                          </td>
                          {canEdit && (
                            <td className="py-2.5 px-4 text-right whitespace-nowrap">
                              {isEditing ? (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={handleSaveEditedEquipment}
                                    className="px-2 py-1 bg-emerald-600 text-white rounded text-[11px] font-bold cursor-pointer"
                                  >
                                    Salvar
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingEqId(null);
                                      setEditingEqData(null);
                                    }}
                                    className="p-1 text-slate-500 hover:bg-slate-100 rounded cursor-pointer"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              ) : (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingEqId(eq.id);
                                      setEditingEqData({ ...eq });
                                    }}
                                    className="p-1.5 text-indigo-600 hover:bg-indigo-50 rounded-lg cursor-pointer"
                                    title="Editar equipamento"
                                  >
                                    <Edit2 className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteEquipment(eq.id)}
                                    className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer"
                                    title="Excluir equipamento"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                    {filteredEquipments.length === 0 && (
                      <tr>
                        <td
                          colSpan={canEdit ? 5 : 4}
                          className="py-8 text-center text-xs text-slate-500"
                        >
                          Nenhum equipamento encontrado com os filtros atuais.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
