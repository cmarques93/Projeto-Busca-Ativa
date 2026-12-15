import React, { useMemo, useRef, useState } from 'react';
import {
  Upload,
  FileSpreadsheet,
  FileText,
  X,
  CheckCircle2,
  AlertTriangle,
  Download,
  Loader2,
  RefreshCw,
  ArrowRight,
  Layers,
  Users,
  BookOpen,
} from 'lucide-react';
import {
  AnnualTimetableCriteria,
  AtpcaBlockRule,
  CurriculumMatrixCategory,
  CurriculumMatrixItem,
  SchoolClass,
  TimetableGridCell,
  TimetablePeriodDef,
  TimetableTeacherProfile,
  TimetableWorkspace
} from '../types';
import { storageService } from '../data/storageService';
import {
  WEEKDAYS,
  getAllCatalogDisciplines,
  getCellKey,
  hasPlatformKeyword,
  inferDisciplineArea,
  isExclusiveGroupDiscipline,
  isNoteDiscipline,
  normalizeAndEnrichTimetableCells,
  normalizeKnowledgeAreaCode,
  normalizeTeacherKey,
  normalizeText
} from '../utils/timetableEngine';
import {
  TimetableImportResult,
  downloadTimetableExcelTemplate,
  isNonTeacherSystemText,
  matchClassNameToSchoolClass,
  parseTimetableExcelFile,
  stripOuterParentheses
} from '../utils/timetableImportParser';

// Abreviações e grafias comuns -> nome padronizado (evita duplicações por acento/abreviação)
const DISCIPLINE_ALIASES: Record<string, string> = {
  'LP': 'Língua Portuguesa',
  'L PORTUGUESA': 'Língua Portuguesa',
  'LING PORTUGUESA': 'Língua Portuguesa',
  'LINGUA PORTUGUESA': 'Língua Portuguesa',
  'PORT': 'Língua Portuguesa',
  'PORTUGUES': 'Língua Portuguesa',
  'MAT': 'Matemática',
  'MATEMATICA': 'Matemática',
  'HIST': 'História',
  'HISTORIA': 'História',
  'GEO': 'Geografia',
  'GEOGRAFIA': 'Geografia',
  'CIEN': 'Ciências',
  'CIENC': 'Ciências',
  'CIENCIAS': 'Ciências',
  'BIO': 'Biologia',
  'BIOLOGIA': 'Biologia',
  'FIS': 'Física',
  'FISICA': 'Física',
  'QUI': 'Química',
  'QUIM': 'Química',
  'QUIMICA': 'Química',
  'ING': 'Língua Inglesa',
  'INGLES': 'Língua Inglesa',
  'LEM': 'Língua Inglesa',
  'LINGUA INGLESA': 'Língua Inglesa',
  'ART': 'Arte',
  'ARTE': 'Arte',
  'ARTES': 'Arte',
  'EF': 'Educação Física',
  'EDF': 'Educação Física',
  'ED FIS': 'Educação Física',
  'ED FISICA': 'Educação Física',
  'EDUC FISICA': 'Educação Física',
  'EDUCACAO FISICA': 'Educação Física',
  'FIL': 'Filosofia',
  'FILO': 'Filosofia',
  'FILOSOFIA': 'Filosofia',
  'SOC': 'Sociologia',
  'SOCIO': 'Sociologia',
  'SOCIOLOGIA': 'Sociologia',
  'RED': 'Redação e Leitura',
  'REDACAO': 'Redação e Leitura',
  'REDACAO E LEITURA': 'Redação e Leitura',
  'OE': 'Orientação de Estudos',
  'ORIENTACAO DE ESTUDOS': 'Orientação de Estudos',
  'ORIENTACAO ESTUDOS': 'Orientação de Estudos',
  'TEC': 'Tecnologia e Inovação',
  'TECH': 'Tecnologia e Inovação',
  'TECNOLOGIA': 'Tecnologia e Inovação',
  'TECNOLOGIA E INOVACAO': 'Tecnologia e Inovação',
  'PV': 'Projeto de Vida',
  'PROJETO DE VIDA': 'Projeto de Vida',
  'PRATICAS': 'Práticas Experimentais',
  'PRATICAS EXPERIMENTAIS': 'Práticas Experimentais',
  'ED FIN': 'Educação Financeira',
  'ED FINANC': 'Educação Financeira',
  'ED FINANCEIRA': 'Educação Financeira',
  'EDUC FINANCEIRA': 'Educação Financeira',
  'EDUCACAO FINANCEIRA': 'Educação Financeira',
  'FINANCEIRA': 'Educação Financeira',
  'ED PROF': 'Educação Profissional',
  'EDU PROF': 'Educação Profissional',
  'ED PROFISSIONAL': 'Educação Profissional',
  'EDU PROFISSIONAL': 'Educação Profissional',
  'EDUCACAO PROFISSIONAL': 'Educação Profissional',
  'ELETIVA': 'Eletiva',
  'ELETIVAS': 'Eletiva',
  'TUTORIA': 'Tutoria',
};

function cleanDisciplineCompareKey(raw?: string): string {
  return normalizeText(stripOuterParentheses(raw || ''))
    .replace(/[()./\-_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getFirstNameToken(raw?: string): string {
  const norm = normalizeTeacherKey(raw);
  if (!norm) return '';
  return norm.split(/\s+/)[0] || '';
}

interface TeacherMatchMeta {
  status: 'exact' | 'first_name' | 'ambiguous' | 'unmatched';
  candidates: string[];
}

interface TimetableImportModalProps {
  workspace: TimetableWorkspace;
  criteria: AnnualTimetableCriteria;
  classes: SchoolClass[];
  onClose: () => void;
  onConfirmImport: (nextWorkspace: TimetableWorkspace, message: string) => void;
}

export const TimetableImportModal: React.FC<TimetableImportModalProps> = ({
  workspace,
  criteria,
  classes,
  onClose,
  onConfirmImport,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [loadingStep, setLoadingStep] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [parsedResult, setParsedResult] = useState<TimetableImportResult | null>(null);
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [selectedSheetOption, setSelectedSheetOption] = useState<string>('__AUTO__');
  const [isSwitchingSheet, setIsSwitchingSheet] = useState(false);
  const [classMapping, setClassMapping] = useState<Record<string, string>>({});
  const [teacherMapping, setTeacherMapping] = useState<Record<string, string>>({});
  const [teacherMatchMeta, setTeacherMatchMeta] = useState<Record<string, TeacherMatchMeta>>({});
  const [disciplineMapping, setDisciplineMapping] = useState<Record<string, string>>({});

  const [importMode, setImportMode] = useState<'replace' | 'merge'>('replace');
  const [autoRegisterTeachers, setAutoRegisterTeachers] = useState<boolean>(true);
  const [importAuxSheets, setImportAuxSheets] = useState<boolean>(true);
  const [generateMatrixFromCells, setGenerateMatrixFromCells] = useState<boolean>(
    workspace.matrix.length === 0
  );

  // Filtros da prévia
  const [previewDayFilter, setPreviewDayFilter] = useState<string>('todos');
  const [previewClassFilter, setPreviewClassFilter] = useState<string>('todas');

  // Professores cadastrados na escola (usuários Professor/PAAC + perfis da Equipe)
  const registeredTeacherNames = useMemo<string[]>(() => {
    const map = new Map<string, string>();
    const sId = workspace.schoolId || storageService.getActiveSchoolId();
    const users = storageService
      .getUsers(sId)
      .filter(u => u.active !== false && (u.role === 'professor' || u.role === 'gestao_paac'));
    for (const u of users) {
      const key = normalizeTeacherKey(u.name);
      if (key && !map.has(key)) map.set(key, u.name.trim());
    }
    for (const t of workspace.teachers || []) {
      const key = normalizeTeacherKey(t.name);
      if (key && !map.has(key)) map.set(key, t.name.trim());
    }
    return Array.from(map.values()).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [workspace.schoolId, workspace.teachers]);

  // Disciplinas já existentes no catálogo / Matriz Curricular
  const existingCatalogDisciplines = useMemo<string[]>(() => {
    const map = new Map<string, string>();
    for (const d of getAllCatalogDisciplines(workspace)) {
      const k = cleanDisciplineCompareKey(d);
      if (k && !map.has(k)) map.set(k, d.trim());
    }
    return Array.from(map.values()).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [workspace]);

  const readFileAsBase64 = (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = typeof reader.result === 'string' ? reader.result : '';
        resolve(res);
      };
      reader.onerror = () => reject(new Error('Falha ao ler o arquivo selecionado.'));
      reader.readAsDataURL(file);
    });
  };

  // Inicializa mapeamento de Turmas, Professores (por nome completo OU primeiro nome) e Disciplinas (sem duplicação por acento)
  const initializeAllMappings = (result: TimetableImportResult) => {
    // 1. Turmas
    const clsMap: Record<string, string> = {};
    for (const raw of result.rawClassNames) {
      const matched = matchClassNameToSchoolClass(raw, classes);
      clsMap[raw] = matched ? matched.id : '';
    }
    setClassMapping(clsMap);

    // 2. Professores (coleta todos os nomes brutos válidos encontrados nas células, matriz e DB-PROF)
    const rawTeacherSet = new Set<string>();
    for (const e of result.entries) {
      const t = stripOuterParentheses((e.teacherName || '').trim());
      if (!e.fixedLabel && t && !isNonTeacherSystemText(t)) rawTeacherSet.add(t);
    }
    for (const m of result.matrixItems || []) {
      const t = stripOuterParentheses((m.teacherName || '').trim());
      if (t && !isNonTeacherSystemText(t)) rawTeacherSet.add(t);
    }
    for (const pt of result.teachers || []) {
      const t = stripOuterParentheses((pt.name || '').trim());
      if (t && !isNonTeacherSystemText(t)) rawTeacherSet.add(t);
    }

    const regByFullKey = new Map<string, string>();
    const regByFirstName = new Map<string, string[]>();
    for (const regName of registeredTeacherNames) {
      const fullKey = normalizeTeacherKey(regName);
      if (fullKey) regByFullKey.set(fullKey, regName);
      const first = getFirstNameToken(regName);
      if (first) {
        const arr = regByFirstName.get(first) || [];
        arr.push(regName);
        regByFirstName.set(first, arr);
      }
    }

    const tMap: Record<string, string> = {};
    const tMeta: Record<string, TeacherMatchMeta> = {};

    for (const rawName of Array.from(rawTeacherSet)) {
      const fullKey = normalizeTeacherKey(rawName);
      const exactMatch = regByFullKey.get(fullKey);
      if (exactMatch) {
        tMap[rawName] = exactMatch;
        tMeta[rawName] = { status: 'exact', candidates: [exactMatch] };
        continue;
      }

      // Tenta corresponder pelo primeiro nome (ignorando acentos/caixa)
      const firstToken = getFirstNameToken(rawName);
      const firstCandidates = firstToken ? regByFirstName.get(firstToken) || [] : [];

      if (firstCandidates.length === 1) {
        tMap[rawName] = firstCandidates[0];
        tMeta[rawName] = { status: 'first_name', candidates: firstCandidates };
      } else if (firstCandidates.length > 1) {
        // Homônimos de primeiro nome (ex.: dois "Carlos"): solicita seleção explícita do usuário!
        tMap[rawName] = '';
        tMeta[rawName] = { status: 'ambiguous', candidates: firstCandidates };
      } else {
        // Também tenta match por substring de sobrenome/nome se houver 1 candidato único
        const partialCandidates = registeredTeacherNames.filter(reg => {
          const rk = normalizeTeacherKey(reg);
          return fullKey.length >= 3 && (rk.includes(fullKey) || fullKey.includes(rk));
        });
        if (partialCandidates.length === 1) {
          tMap[rawName] = partialCandidates[0];
          tMeta[rawName] = { status: 'first_name', candidates: partialCandidates };
        } else if (partialCandidates.length > 1) {
          tMap[rawName] = '';
          tMeta[rawName] = { status: 'ambiguous', candidates: partialCandidates };
        } else {
          // Sem correspondência: solicita que selecione o professor da escola (ou mantenha como novo)
          tMap[rawName] = '';
          tMeta[rawName] = { status: 'unmatched', candidates: [] };
        }
      }
    }
    setTeacherMapping(tMap);
    setTeacherMatchMeta(tMeta);

    // 3. Disciplinas (unifica acentos, caixa e abreviações contra o catálogo da escola)
    const rawDiscSet = new Set<string>();
    for (const e of result.entries) {
      const d = (e.discipline || '').trim();
      if (!e.fixedLabel && d) rawDiscSet.add(d);
    }
    for (const m of result.matrixItems || []) {
      const d = (m.discipline || '').trim();
      if (d) rawDiscSet.add(d);
    }

    const catalogByKey = new Map<string, string>();
    for (const cat of existingCatalogDisciplines) {
      const k = cleanDisciplineCompareKey(cat);
      if (k) catalogByKey.set(k, cat);
    }

    const dMap: Record<string, string> = {};
    // Também garante que grafias diferentes dentro do próprio arquivo (ex: "Matematica" e "Matemática") converjam para a mesma chave
    const seenCanonicalByKey = new Map<string, string>();

    for (const rawDisc of Array.from(rawDiscSet)) {
      const cleanDisplay = stripOuterParentheses(rawDisc);
      const cleanKey = cleanDisciplineCompareKey(cleanDisplay);
      if (!cleanKey) continue;
      // 3a. Já existe no catálogo da escola (ignorando acentos/caixa/pontuação)?
      if (catalogByKey.has(cleanKey)) {
        dMap[rawDisc] = catalogByKey.get(cleanKey)!;
        continue;
      }
      // 3b. Abreviação ou grafia sem acento conhecida -> verifica se a forma canônica está no catálogo
      const aliasCanonical = DISCIPLINE_ALIASES[cleanKey];
      if (aliasCanonical) {
        const aliasKey = cleanDisciplineCompareKey(aliasCanonical);
        dMap[rawDisc] = catalogByKey.get(aliasKey) || aliasCanonical;
        continue;
      }
      // 3c. Outra variação com mesmo texto sem acento dentro do arquivo?
      if (seenCanonicalByKey.has(cleanKey)) {
        dMap[rawDisc] = seenCanonicalByKey.get(cleanKey)!;
        continue;
      }
      // Prefere a grafia limpa (sem parênteses externos residuais)
      seenCanonicalByKey.set(cleanKey, cleanDisplay);
      dMap[rawDisc] = cleanDisplay;
    }
    setDisciplineMapping(dMap);
  };

  const handleFile = async (file: File) => {
    setErrorMsg(null);
    setParsedResult(null);
    setUploadedFile(file);
    setSelectedSheetOption('__AUTO__');

    const lower = file.name.toLowerCase();
    const isPdf = lower.endsWith('.pdf') || file.type === 'application/pdf';
    const isExcel =
      lower.endsWith('.xlsx') ||
      lower.endsWith('.xls') ||
      lower.endsWith('.csv');

    if (!isPdf && !isExcel) {
      setErrorMsg('Formato não suportado. Envie um arquivo Excel (.xlsx, .xls, .csv) ou PDF (.pdf).');
      return;
    }

    if (file.size > 15 * 1024 * 1024) {
      setErrorMsg('Arquivo muito grande (limite de 15 MB).');
      return;
    }

    setIsLoading(true);
    try {
      if (isExcel) {
        setLoadingStep('Lendo abas e células da planilha Excel...');
        const result = await parseTimetableExcelFile(
          file,
          classes,
          workspace.periods || [],
          criteria,
          registeredTeacherNames,
          '__AUTO__'
        );
        setParsedResult(result);
        initializeAllMappings(result);
        if (result.matrixItems.length > 0) {
          setImportAuxSheets(true);
          setGenerateMatrixFromCells(false);
        }
      } else {
        setLoadingStep('Lendo tabelas e aulas do PDF (sem alterar nem inventar dados)...');
        const base64 = await readFileAsBase64(file);
        const resp = await fetch('/api/timetable/import-pdf', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fileBase64: base64,
            fileName: file.name,
            classes: classes.map(c => ({ id: c.id, name: c.name })),
            periods: workspace.periods || [],
            fixedTerms: criteria.preservedFixedTerms || [],
          }),
        });
        const data = await resp.json();
        if (!resp.ok) {
          throw new Error(data?.error || 'Não foi possível interpretar o PDF enviado.');
        }

        const rawEntries = Array.isArray(data.entries) ? data.entries : [];
        const entries = rawEntries
          .map((e: any) => {
            const disc = stripOuterParentheses(String(e.discipline || '').trim());
            const rawProf = stripOuterParentheses(String(e.teacherName || '').trim());
            const prof = isNonTeacherSystemText(rawProf) ? '' : rawProf;
            return {
              ...e,
              discipline: isNonTeacherSystemText(disc) ? '' : disc,
              teacherName: prof,
            };
          })
          .filter((e: any) => Boolean(e.fixedLabel) || Boolean(e.discipline));
        const rawClassNames = Array.from(
          new Set<string>(entries.map((e: any) => String(e.rawClassName || '').trim()).filter(Boolean))
        );

        const result: TimetableImportResult = {
          sourceType: 'pdf',
          fileName: file.name,
          entries,
          rawClassNames,
          matrixItems: [],
          teachers: [],
          atpcaRules: [],
          warnings: Array.isArray(data.warnings) ? data.warnings : [],
          sheetsDetected: ['PDF'],
        };
        if (entries.length === 0) {
          result.warnings.push(
            'Nenhuma aula estruturada foi localizada neste PDF. Se o documento for uma imagem escaneada de baixa qualidade ou layout diferente, tente exportar para Excel (.xlsx).'
          );
        }
        setParsedResult(result);
        initializeAllMappings(result);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erro ao processar o arquivo selecionado.');
    } finally {
      setIsLoading(false);
      setLoadingStep('');
    }
  };

  // Reprocessa a planilha lendo APENAS a aba escolhida pelo usuário (ou volta para o modo automático)
  const handleSelectSheet = async (sheetChoice: string) => {
    if (!uploadedFile) return;
    setErrorMsg(null);
    setSelectedSheetOption(sheetChoice);
    setIsSwitchingSheet(true);
    try {
      const result = await parseTimetableExcelFile(
        uploadedFile,
        classes,
        workspace.periods || [],
        criteria,
        registeredTeacherNames,
        sheetChoice
      );
      setParsedResult(result);
      initializeAllMappings(result);
      if (sheetChoice !== '__AUTO__') {
        setImportAuxSheets(false);
      } else if (result.matrixItems.length > 0) {
        setImportAuxSheets(true);
        setGenerateMatrixFromCells(false);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erro ao ler a aba selecionada.');
    } finally {
      setIsSwitchingSheet(false);
    }
  };

  // Resolve nome final do professor com base no mapeamento do usuário
  const resolveTeacherName = (raw?: string): string => {
    const clean = stripOuterParentheses((raw || '').trim());
    if (!clean || isNonTeacherSystemText(clean)) return '';
    const mapped = teacherMapping[clean] || teacherMapping[(raw || '').trim()];
    if (!mapped) return '';
    if (mapped.startsWith('__NEW__:')) return mapped.slice('__NEW__:'.length);
    if (mapped === '__IGNORE__') return '';
    return mapped;
  };

  // Resolve nome final da disciplina com base no mapeamento do usuário
  const resolveDisciplineName = (raw?: string): string => {
    const clean = (raw || '').trim();
    if (!clean) return '';
    return stripOuterParentheses((disciplineMapping[clean] || clean).trim());
  };

  const rawTeachersList = useMemo(
    () =>
      Object.keys(teacherMatchMeta).sort((a, b) => {
        // Coloca os que precisam de atenção (ambiguous / unmatched) no topo!
        const aUnresolved = !teacherMapping[a] ? 0 : 1;
        const bUnresolved = !teacherMapping[b] ? 0 : 1;
        if (aUnresolved !== bUnresolved) return aUnresolved - bUnresolved;
        return a.localeCompare(b, 'pt-BR');
      }),
    [teacherMatchMeta, teacherMapping]
  );

  const unresolvedTeachersCount = useMemo(
    () => rawTeachersList.filter(raw => !teacherMapping[raw]).length,
    [rawTeachersList, teacherMapping]
  );

  const rawDisciplinesList = useMemo(
    () => Object.keys(disciplineMapping).sort((a, b) => a.localeCompare(b, 'pt-BR')),
    [disciplineMapping]
  );

  const disciplineOptionsForSelect = useMemo(() => {
    const set = new Set<string>([
      ...existingCatalogDisciplines,
      ...Object.values(DISCIPLINE_ALIASES),
      ...Object.values(disciplineMapping),
    ]);
    return Array.from(set)
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [existingCatalogDisciplines, disciplineMapping]);

  const mappedEntries = useMemo(() => {
    if (!parsedResult) return [];
    const classById = new Map<string, SchoolClass>(classes.map(c => [c.id, c]));
    return parsedResult.entries
      .map(entry => {
        const targetClassId = classMapping[entry.rawClassName];
        const targetClass = targetClassId ? classById.get(targetClassId) : undefined;
        const resolvedProf = entry.fixedLabel ? '' : resolveTeacherName(entry.teacherName);
        const resolvedDisc = entry.fixedLabel ? '' : resolveDisciplineName(entry.discipline);
        return {
          ...entry,
          teacherName: resolvedProf,
          discipline: resolvedDisc,
          targetClassId: targetClass?.id || '',
          targetClassName: targetClass?.name || '',
        };
      })
      .filter(e => Boolean(e.targetClassId));
  }, [parsedResult, classMapping, teacherMapping, disciplineMapping, classes]);

  const detectedUniqueTeachers = useMemo(() => {
    const map = new Map<string, string>();
    for (const e of mappedEntries) {
      const t = (e.teacherName || '').trim();
      if (t) {
        const key = normalizeTeacherKey(t);
        if (key && !map.has(key)) map.set(key, t);
      }
    }
    if (parsedResult) {
      for (const t of parsedResult.teachers) {
        const resolved = resolveTeacherName(t.name);
        const key = normalizeTeacherKey(resolved);
        if (key && !map.has(key)) map.set(key, resolved);
      }
    }
    return Array.from(map.values());
  }, [mappedEntries, parsedResult, teacherMapping]);

  const filteredPreviewEntries = useMemo(() => {
    return mappedEntries.filter(e => {
      if (previewDayFilter !== 'todos' && String(e.dayOfWeek) !== previewDayFilter) return false;
      if (previewClassFilter !== 'todas' && e.targetClassId !== previewClassFilter) return false;
      return true;
    });
  }, [mappedEntries, previewDayFilter, previewClassFilter]);

  const fixedCount = useMemo(
    () => mappedEntries.filter(e => Boolean(e.fixedLabel)).length,
    [mappedEntries]
  );

  const regularCount = mappedEntries.length - fixedCount;

  const unmappedClassCount = useMemo(() => {
    if (!parsedResult) return 0;
    return parsedResult.rawClassNames.filter(raw => !classMapping[raw]).length;
  }, [parsedResult, classMapping]);

  const handleConfirm = () => {
    if (!parsedResult) return;
    if (mappedEntries.length === 0 && (!importAuxSheets || parsedResult.matrixItems.length === 0)) {
      setErrorMsg('Mapeie ao menos uma turma com aulas válidas antes de confirmar a importação.');
      return;
    }

    if (unresolvedTeachersCount > 0) {
      setErrorMsg(
        `Ainda há ${unresolvedTeachersCount} professor(es) sem correspondência selecionada. Selecione o professor correspondente na lista (ou escolha "Manter como novo") antes de confirmar.`
      );
      return;
    }

    const teachingPeriods = (workspace.periods || []).filter(p => !p.isBreak && p.number > 0);
    const periodByNumber = new Map<number, TimetablePeriodDef>(
      teachingPeriods.map(p => [p.number, p])
    );
    const classById = new Map<string, SchoolClass>(classes.map(c => [c.id, c]));

    // 1. Construir células da grade já com nomes de Professores e Disciplinas padronizados
    const nextCellMap = new Map<string, TimetableGridCell>();
    if (importMode === 'merge') {
      for (const existing of workspace.cells || []) {
        nextCellMap.set(getCellKey(existing.dayOfWeek, existing.periodId, existing.classId), existing);
      }
    }

    let skippedUnknownPeriods = 0;
    for (const item of mappedEntries) {
      const pDef = periodByNumber.get(item.periodNumber);
      if (!pDef) {
        skippedUnknownPeriods++;
        continue;
      }

      const key = getCellKey(item.dayOfWeek, pDef.id, item.targetClassId);
      const isFixed = Boolean(item.fixedLabel);
      const disc = isFixed ? '' : (item.discipline || '').trim();
      const prof = isFixed ? '' : (item.teacherName || '').trim();

      let category: TimetableGridCell['category'] = 'manual';
      if (isFixed) {
        category = 'fixed';
      } else if (isNoteDiscipline(disc, criteria)) {
        category = 'note';
      } else if (isExclusiveGroupDiscipline(disc, criteria)) {
        category = 'ema';
      } else {
        category = 'rest';
      }

      const hasPlat = !isFixed && (category === 'note' || hasPlatformKeyword(disc, criteria));

      nextCellMap.set(key, {
        id: key,
        dayOfWeek: item.dayOfWeek,
        periodId: pDef.id,
        periodNumber: pDef.number,
        periodLabel: pDef.label,
        classId: item.targetClassId,
        className: item.targetClassName,
        discipline: disc,
        teacherName: prof,
        category,
        fixedLabel: isFixed ? (item.fixedLabel || '').trim().toUpperCase() : undefined,
        locked: false,
        hasPlatform: hasPlat,
        platformName: hasPlat ? disc : undefined,
      });
    }

    const nextCells = Array.from(nextCellMap.values());

    // 2. Professores (sem duplicação — respeita 100% o vínculo feito no mapeamento)
    let nextTeachers: TimetableTeacherProfile[] = [...(workspace.teachers || [])];
    const existingTeacherKeys = new Set(nextTeachers.map(t => normalizeTeacherKey(t.name)));

    if (importAuxSheets && parsedResult.teachers.length > 0) {
      for (const pt of parsedResult.teachers) {
        const resolvedName = resolveTeacherName(pt.name);
        const key = normalizeTeacherKey(resolvedName);
        if (!key || existingTeacherKeys.has(key)) continue;
        existingTeacherKeys.add(key);
        const normArea = normalizeKnowledgeAreaCode(pt.area) || 'LGG';
        nextTeachers.push({
          id: `prof_imp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: resolvedName,
          area: normArea,
          areas: [normArea],
          multiplicaDay: pt.multiplicaDay,
          multiplicaPeriods: pt.multiplicaPeriods || [],
          dailyLimit: pt.dailyLimit || criteria.defaultTeacherDailyLimit || 7,
        });
      }
    }

    if (autoRegisterTeachers) {
      for (const tName of detectedUniqueTeachers) {
        const key = normalizeTeacherKey(tName);
        if (!key || existingTeacherKeys.has(key)) continue;
        existingTeacherKeys.add(key);

        const areaSet = new Set<string>();
        for (const c of nextCells) {
          if (!c.fixedLabel && normalizeTeacherKey(c.teacherName) === key) {
            const a = normalizeKnowledgeAreaCode(inferDisciplineArea(c.discipline, criteria));
            if (a) areaSet.add(a);
          }
        }
        const inferredAreas = Array.from(areaSet);
        const primaryArea = inferredAreas[0] || 'LGG';

        nextTeachers.push({
          id: `prof_imp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: tName,
          area: primaryArea,
          areas: inferredAreas.length > 0 ? inferredAreas : undefined,
          multiplicaPeriods: [],
          dailyLimit: criteria.defaultTeacherDailyLimit || 7,
        });
      }
    }

    // 3. ATPCA
    let nextAtpca: AtpcaBlockRule[] = [...(workspace.atpcaRules || [])];
    if (importAuxSheets && parsedResult.atpcaRules.length > 0) {
      const existingAtpcaSig = new Set(
        nextAtpca.map(a => `${normalizeText(a.area)}__${a.dayOfWeek}__${(a.periodNumbers || []).join(',')}`)
      );
      for (const r of parsedResult.atpcaRules) {
        const normArea = normalizeKnowledgeAreaCode(r.area) || r.area;
        const sig = `${normalizeText(normArea)}__${r.dayOfWeek}__${r.periods.join(',')}`;
        if (existingAtpcaSig.has(sig)) continue;
        existingAtpcaSig.add(sig);
        nextAtpca.push({
          id: `atpca_imp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          area: normArea,
          dayOfWeek: r.dayOfWeek,
          periodNumbers: r.periods,
          label: r.label,
        });
      }
    }

    // 4. Matrizes Curriculares (com professores e disciplinas já unificados)
    let nextMatrix: CurriculumMatrixItem[] = [...(workspace.matrix || [])];
    if (importAuxSheets && parsedResult.matrixItems.length > 0) {
      const importedMatrix: CurriculumMatrixItem[] = [];
      for (const m of parsedResult.matrixItems) {
        const clsId = classMapping[m.rawClassName];
        const cls = clsId ? classById.get(clsId) : undefined;
        if (!cls) continue;
        const resolvedDisc = resolveDisciplineName(m.discipline);
        const resolvedProf = resolveTeacherName(m.teacherName);
        importedMatrix.push({
          id: `mat_imp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          category: m.category,
          classId: cls.id,
          className: cls.name,
          discipline: resolvedDisc,
          teacherName: resolvedProf,
          weeklyLessons: m.weeklyLessons,
          hasPlatform: m.category === 'note' || hasPlatformKeyword(resolvedDisc, criteria),
        });
      }
      if (importedMatrix.length > 0) {
        nextMatrix = importMode === 'replace' ? importedMatrix : [...nextMatrix, ...importedMatrix];
      }
    } else if (generateMatrixFromCells) {
      const countMap = new Map<
        string,
        {
          category: CurriculumMatrixCategory;
          classId: string;
          className: string;
          discipline: string;
          teacherName: string;
          weeklyLessons: number;
          hasPlatform: boolean;
        }
      >();
      for (const cell of nextCells) {
        if (cell.fixedLabel || !cell.discipline) continue;
        const cat: CurriculumMatrixCategory =
          cell.category === 'note' ? 'note' : cell.category === 'ema' ? 'ema' : 'rest';
        const k = `${cell.classId}__${normalizeText(cell.discipline)}__${normalizeTeacherKey(cell.teacherName || '')}`;
        const prev = countMap.get(k);
        if (prev) {
          prev.weeklyLessons += 1;
        } else {
          countMap.set(k, {
            category: cat,
            classId: cell.classId,
            className: cell.className,
            discipline: cell.discipline,
            teacherName: cell.teacherName || '',
            weeklyLessons: 1,
            hasPlatform: Boolean(cell.hasPlatform),
          });
        }
      }
      const generated: CurriculumMatrixItem[] = Array.from(countMap.values()).map(g => ({
        id: `mat_gen_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        ...g,
      }));
      if (generated.length > 0) {
        nextMatrix = generated;
      }
    }

    const rawWorkspace: TimetableWorkspace = {
      ...workspace,
      cells: nextCells,
      teachers: nextTeachers,
      atpcaRules: nextAtpca,
      matrix: nextMatrix,
      updatedAt: new Date().toISOString(),
    };
    const nextWorkspace = normalizeAndEnrichTimetableCells(rawWorkspace).workspace;

    const parts: string[] = [
      `Importação concluída (${parsedResult.fileName}): ${mappedEntries.length - skippedUnknownPeriods} célula(s) carregadas na grade`,
    ];
    if (skippedUnknownPeriods > 0) {
      parts.push(`${skippedUnknownPeriods} aula(s) fora do intervalo de períodos da escola ignoradas`);
    }
    if (nextMatrix.length > workspace.matrix.length || (generateMatrixFromCells && nextMatrix.length > 0)) {
      parts.push(`${nextMatrix.length} carga(s) na matriz`);
    }

    onConfirmImport(nextWorkspace, parts.join(' • ') + '!');
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-indigo-500/20 border border-indigo-400/30">
              <Upload className="w-5 h-5 text-indigo-300" />
            </div>
            <div>
              <h3 className="text-sm font-black">Importar Horário Atual (Excel ou PDF)</h3>
              <p className="text-[11px] text-slate-300">
                Vincula automaticamente turmas, disciplinas (ignorando acentos) e professores pelo primeiro nome para evitar duplicações.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-5 flex-1">
          {errorMsg && (
            <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* ETAPA 1: UPLOAD DO ARQUIVO */}
          {!parsedResult && !isLoading && (
            <div className="space-y-4">
              <div
                onDragOver={e => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={e => {
                  e.preventDefault();
                  setIsDragging(false);
                  const f = e.dataTransfer.files?.[0];
                  if (f) handleFile(f);
                }}
                onClick={() => fileInputRef.current?.click()}
                className={`border-2 border-dashed rounded-2xl p-8 text-center cursor-pointer transition-all ${
                  isDragging
                    ? 'border-indigo-500 bg-indigo-50/70'
                    : 'border-slate-300 hover:border-indigo-400 hover:bg-slate-50'
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,.xlsx,.xls,.csv"
                  className="hidden"
                  onChange={e => {
                    const f = e.target.files?.[0];
                    if (f) handleFile(f);
                    e.target.value = '';
                  }}
                />
                <div className="flex items-center justify-center gap-3 mb-3">
                  <div className="p-3 rounded-2xl bg-emerald-100 text-emerald-700">
                    <FileSpreadsheet className="w-7 h-7" />
                  </div>
                  <div className="p-3 rounded-2xl bg-rose-100 text-rose-700">
                    <FileText className="w-7 h-7" />
                  </div>
                </div>
                <p className="text-sm font-black text-slate-900">
                  Clique para selecionar ou arraste o arquivo de horário aqui
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  Formatos aceitos: <strong>Excel (.xlsx, .xls)</strong>, <strong>CSV (.csv)</strong> ou <strong>PDF (.pdf)</strong> (até 15 MB)
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="p-4 rounded-xl bg-emerald-50/70 border border-emerald-200 space-y-1.5">
                  <h4 className="text-xs font-black text-emerald-950 flex items-center gap-1.5">
                    <FileSpreadsheet className="w-4 h-4 text-emerald-700" />
                    <span>Vínculo Inteligente (Zero Duplicação)</span>
                  </h4>
                  <p className="text-[11px] text-emerald-900 leading-relaxed">
                    Mesmo que a planilha contenha apenas o <strong>primeiro nome do professor</strong> ou matérias sem acento/abreviadas, o sistema vincula automaticamente ao cadastro da escola e solicita confirmação caso haja homônimos ou nomes novos.
                  </p>
                </div>

                <div className="p-4 rounded-xl bg-indigo-50/70 border border-indigo-200 space-y-1.5">
                  <h4 className="text-xs font-black text-indigo-950 flex items-center gap-1.5">
                    <FileText className="w-4 h-4 text-indigo-700" />
                    <span>Leitura de Excel, CSV ou PDF</span>
                  </h4>
                  <p className="text-[11px] text-indigo-900 leading-relaxed">
                    Extrai aulas, disciplinas, professores e atividades fixas, exibindo o mapeamento de turmas, professores e disciplinas para conferência antes de gravar.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                <span className="text-[11px] text-slate-500">
                  Deseja um arquivo de exemplo já com as turmas cadastradas na sua escola?
                </span>
                <button
                  type="button"
                  onClick={() => downloadTimetableExcelTemplate(classes, workspace.periods || [])}
                  className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Baixar Modelo Excel (.xlsx)</span>
                </button>
              </div>
            </div>
          )}

          {/* LOADING */}
          {isLoading && (
            <div className="py-16 flex flex-col items-center justify-center text-center space-y-3">
              <Loader2 className="w-10 h-10 text-indigo-600 animate-spin" />
              <p className="text-sm font-black text-slate-900">{loadingStep || 'Processando arquivo...'}</p>
              <p className="text-xs text-slate-500 max-w-md">
                Aguarde enquanto identificamos os dias da semana, aulas, turmas, disciplinas e docentes exatamente conforme o documento enviado.
              </p>
            </div>
          )}

          {/* ETAPA 2: PRÉVIA & MAPEAMENTOS (TURMAS, PROFESSORES E DISCIPLINAS) */}
          {parsedResult && !isLoading && (
            <div className="space-y-4">
              {/* Arquivo carregado + botão trocar */}
              <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div className="flex items-center gap-2">
                  {parsedResult.sourceType === 'excel' ? (
                    <FileSpreadsheet className="w-5 h-5 text-emerald-600" />
                  ) : (
                    <FileText className="w-5 h-5 text-rose-600" />
                  )}
                  <div>
                    <p className="text-xs font-black text-slate-900">{parsedResult.fileName}</p>
                    <p className="text-[11px] text-slate-500">
                      Abas/origem: {parsedResult.sheetsDetected.join(', ')}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setParsedResult(null);
                    setUploadedFile(null);
                    setSelectedSheetOption('__AUTO__');
                    setErrorMsg(null);
                  }}
                  className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-xs font-bold text-slate-700 flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Enviar Outro Arquivo</span>
                </button>
              </div>

              {/* Seletor de Aba Única da Planilha Excel */}
              {parsedResult.sourceType === 'excel' && parsedResult.sheetsDetected.length > 0 && (
                <div className="p-3.5 rounded-xl bg-indigo-50/70 border border-indigo-200 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-black text-indigo-950 uppercase flex items-center gap-1.5">
                        <FileSpreadsheet className="w-4 h-4 text-indigo-600" />
                        <span>
                          Aba da Planilha para Importar ({parsedResult.sheetsDetected.length}{' '}
                          {parsedResult.sheetsDetected.length === 1 ? 'aba encontrada' : 'abas encontradas'})
                        </span>
                      </p>
                      <p className="text-[11px] text-indigo-800/80 mt-0.5">
                        {selectedSheetOption === '__AUTO__'
                          ? `Modo automático ativo${parsedResult.selectedSheet ? ` (lendo grade de "${parsedResult.selectedSheet}")` : ''}. Clique em uma aba abaixo para importar apenas ela.`
                          : `Importando exclusivamente a aba "${selectedSheetOption}" (todas as demais abas são ignoradas).`}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {isSwitchingSheet && (
                        <Loader2 className="w-4 h-4 text-indigo-600 animate-spin" />
                      )}
                      <select
                        value={selectedSheetOption}
                        onChange={e => handleSelectSheet(e.target.value)}
                        disabled={isSwitchingSheet}
                        className="px-2.5 py-1.5 rounded-lg border border-indigo-300 bg-white text-xs font-bold text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
                      >
                        <option value="__AUTO__">Automático (aba principal detectada)</option>
                        {parsedResult.sheetsDetected.map(sheetName => (
                          <option key={sheetName} value={sheetName}>
                            Importar apenas a aba: {sheetName}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Lista visual de todas as abas detectadas para seleção em 1 clique */}
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      disabled={isSwitchingSheet}
                      onClick={() => handleSelectSheet('__AUTO__')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                        selectedSheetOption === '__AUTO__'
                          ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                          : 'bg-white text-slate-700 border-slate-200 hover:border-indigo-400 hover:text-indigo-700'
                      }`}
                    >
                      Automático
                    </button>
                    {parsedResult.sheetsDetected.map(sheetName => {
                      const isActive = selectedSheetOption === sheetName;
                      const isAutoPicked =
                        selectedSheetOption === '__AUTO__' && parsedResult.selectedSheet === sheetName;
                      return (
                        <button
                          key={sheetName}
                          type="button"
                          disabled={isSwitchingSheet}
                          onClick={() => handleSelectSheet(sheetName)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                            isActive
                              ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                              : isAutoPicked
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-300 hover:border-indigo-400'
                              : 'bg-white text-slate-700 border-slate-200 hover:border-indigo-400 hover:text-indigo-700'
                          }`}
                        >
                          {sheetName}
                          {isAutoPicked ? ' (detectada)' : ''}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Avisos */}
              {parsedResult.warnings.length > 0 && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs space-y-1">
                  <p className="font-black flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600" />
                    <span>Observações da leitura:</span>
                  </p>
                  {parsedResult.warnings.map((w, idx) => (
                    <p key={idx} className="text-[11px]">• {w}</p>
                  ))}
                </div>
              )}

              {/* KPIs da prévia */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200">
                  <p className="text-[10px] font-bold uppercase text-indigo-700">Aulas Regulares</p>
                  <p className="text-xl font-black text-indigo-950">{regularCount}</p>
                </div>
                <div className="p-3 rounded-xl bg-slate-100 border border-slate-200">
                  <p className="text-[10px] font-bold uppercase text-slate-600">Atividades Fixas</p>
                  <p className="text-xl font-black text-slate-900">{fixedCount}</p>
                </div>
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
                  <p className="text-[10px] font-bold uppercase text-emerald-700">Turmas Mapeadas</p>
                  <p className="text-xl font-black text-emerald-950">
                    {parsedResult.rawClassNames.length - unmappedClassCount}/{parsedResult.rawClassNames.length}
                  </p>
                </div>
                <div
                  className={`p-3 rounded-xl border ${
                    unresolvedTeachersCount > 0
                      ? 'bg-amber-50 border-amber-300'
                      : 'bg-purple-50 border-purple-200'
                  }`}
                >
                  <p
                    className={`text-[10px] font-bold uppercase ${
                      unresolvedTeachersCount > 0 ? 'text-amber-800' : 'text-purple-700'
                    }`}
                  >
                    Professores Vinculados
                  </p>
                  <p
                    className={`text-xl font-black ${
                      unresolvedTeachersCount > 0 ? 'text-amber-950' : 'text-purple-950'
                    }`}
                  >
                    {rawTeachersList.length - unresolvedTeachersCount}/{rawTeachersList.length}
                  </p>
                </div>
              </div>

              {/* Abas auxiliares encontradas no Excel */}
              {(parsedResult.matrixItems.length > 0 ||
                parsedResult.teachers.length > 0 ||
                parsedResult.atpcaRules.length > 0) && (
                <div className="p-3.5 rounded-xl bg-teal-50 border border-teal-200 flex flex-wrap items-center justify-between gap-2 text-xs text-teal-950">
                  <div className="flex items-center gap-2">
                    <Layers className="w-4 h-4 text-teal-700 shrink-0" />
                    <span>
                      Dados adicionais detectados na planilha:{' '}
                      <strong>{parsedResult.matrixItems.length} itens de matriz</strong>,{' '}
                      <strong>{parsedResult.teachers.length} professores (DB-PROF)</strong> e{' '}
                      <strong>{parsedResult.atpcaRules.length} bloqueios ATPCA</strong>.
                    </span>
                  </div>
                  <label className="flex items-center gap-1.5 font-bold cursor-pointer">
                    <input
                      type="checkbox"
                      checked={importAuxSheets}
                      onChange={e => setImportAuxSheets(e.target.checked)}
                    />
                    <span>Importar abas auxiliares</span>
                  </label>
                </div>
              )}

              {/* 1. Mapeamento de Professores (Primeiro Nome -> Nome Completo da Escola) */}
              {rawTeachersList.length > 0 && (
                <div
                  className={`rounded-xl border overflow-hidden ${
                    unresolvedTeachersCount > 0 ? 'border-amber-300' : 'border-slate-200'
                  }`}
                >
                  <div
                    className={`px-4 py-2.5 border-b flex flex-wrap items-center justify-between gap-2 ${
                      unresolvedTeachersCount > 0
                        ? 'bg-amber-50 border-amber-200'
                        : 'bg-slate-50 border-slate-200'
                    }`}
                  >
                    <h4 className="text-xs font-black text-slate-800 uppercase flex items-center gap-1.5">
                      <Users className="w-4 h-4 text-indigo-600" />
                      <span>Mapeamento de Professores (Planilha → Equipe da Escola)</span>
                    </h4>
                    {unresolvedTeachersCount > 0 ? (
                      <span className="text-[11px] font-black text-amber-800 flex items-center gap-1">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        <span>
                          {unresolvedTeachersCount} professor(es) aguardando seleção
                        </span>
                      </span>
                    ) : (
                      <span className="text-[11px] font-bold text-emerald-700 flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Todos vinculados sem duplicação
                      </span>
                    )}
                  </div>
                  <div className="p-3 grid grid-cols-1 md:grid-cols-2 gap-2.5 max-h-60 overflow-y-auto">
                    {rawTeachersList.map(raw => {
                      const selectedVal = teacherMapping[raw] || '';
                      const meta = teacherMatchMeta[raw];
                      const needsAction = !selectedVal;
                      return (
                        <div
                          key={raw}
                          className={`p-2.5 rounded-lg border space-y-1.5 text-xs ${
                            needsAction
                              ? 'bg-amber-50/80 border-amber-300'
                              : 'bg-emerald-50/30 border-emerald-200'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-black text-slate-900 truncate" title={raw}>
                              {raw}
                            </span>
                            {meta?.status === 'first_name' && selectedVal && !selectedVal.startsWith('__NEW__:') && (
                              <span className="text-[10px] font-bold text-emerald-700 bg-emerald-100 px-1.5 py-0.5 rounded">
                                Vinculado pelo 1º nome
                              </span>
                            )}
                            {meta?.status === 'ambiguous' && needsAction && (
                              <span className="text-[10px] font-bold text-amber-900 bg-amber-200 px-1.5 py-0.5 rounded">
                                Mais de 1 com este nome — selecione
                              </span>
                            )}
                            {meta?.status === 'unmatched' && needsAction && (
                              <span className="text-[10px] font-bold text-rose-800 bg-rose-100 px-1.5 py-0.5 rounded">
                                Não encontrado — selecione
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-2">
                            <ArrowRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <select
                              value={selectedVal}
                              onChange={e =>
                                setTeacherMapping(prev => ({ ...prev, [raw]: e.target.value }))
                              }
                              className={`flex-1 min-w-0 px-2 py-1 text-[11px] font-semibold bg-white border rounded-md ${
                                needsAction ? 'border-amber-400 text-amber-950' : 'border-slate-200 text-slate-800'
                              }`}
                            >
                              <option value="">— Selecione o professor da escola —</option>
                              {meta?.candidates && meta.candidates.length > 1 && (
                                <optgroup label="Sugestões com mesmo primeiro nome">
                                  {meta.candidates.map(cand => (
                                    <option key={`cand-${cand}`} value={cand}>
                                      {cand}
                                    </option>
                                  ))}
                                </optgroup>
                              )}
                              <optgroup label="Professores cadastrados na escola">
                                {registeredTeacherNames.map(regName => (
                                  <option key={regName} value={regName}>
                                    {regName}
                                  </option>
                                ))}
                              </optgroup>
                              <optgroup label="Outras opções">
                                <option value={`__NEW__:${raw}`}>
                                  Manter como novo professor: "{raw}"
                                </option>
                                <option value="__IGNORE__">Deixar sem professor</option>
                              </optgroup>
                            </select>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 2. Mapeamento de Disciplinas (Evita Duplicações por Acento/Grafia) */}
              {rawDisciplinesList.length > 0 && (
                <div className="rounded-xl border border-slate-200 overflow-hidden">
                  <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-xs font-black text-slate-800 uppercase flex items-center gap-1.5">
                      <BookOpen className="w-4 h-4 text-teal-600" />
                      <span>Padronização de Disciplinas ({rawDisciplinesList.length} detectadas)</span>
                    </h4>
                    <span className="text-[11px] font-semibold text-teal-700">
                      Acentos e abreviações unificados automaticamente
                    </span>
                  </div>
                  <div className="p-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-48 overflow-y-auto">
                    {rawDisciplinesList.map(rawDisc => {
                      const mappedDisc = disciplineMapping[rawDisc] || rawDisc;
                      const wasNormalized = rawDisc !== mappedDisc;
                      return (
                        <div
                          key={rawDisc}
                          className={`p-2 rounded-lg border flex items-center gap-1.5 text-xs ${
                            wasNormalized
                              ? 'bg-teal-50/50 border-teal-200'
                              : 'bg-slate-50/60 border-slate-200'
                          }`}
                        >
                          <span
                            className="font-bold text-slate-700 truncate min-w-[70px] max-w-[100px]"
                            title={rawDisc}
                          >
                            {rawDisc}
                          </span>
                          <ArrowRight className="w-3 h-3 text-slate-400 shrink-0" />
                          <select
                            value={mappedDisc}
                            onChange={e =>
                              setDisciplineMapping(prev => ({ ...prev, [rawDisc]: e.target.value }))
                            }
                            className="flex-1 min-w-0 px-2 py-1 text-[11px] font-semibold bg-white border border-slate-200 rounded-md"
                          >
                            {!disciplineOptionsForSelect.includes(rawDisc) && (
                              <option value={rawDisc}>{rawDisc} (original)</option>
                            )}
                            {disciplineOptionsForSelect.map(opt => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                          </select>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 3. Mapeamento de Turmas */}
              {parsedResult.rawClassNames.length > 0 && (
                <div className="rounded-xl border border-slate-200 overflow-hidden">
                  <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                    <h4 className="text-xs font-black text-slate-800 uppercase">
                      Mapeamento de Turmas (Arquivo → Sistema)
                    </h4>
                    {unmappedClassCount > 0 ? (
                      <span className="text-[11px] font-bold text-amber-700">
                        {unmappedClassCount} turma(s) sem vínculo automático
                      </span>
                    ) : (
                      <span className="text-[11px] font-bold text-emerald-700 flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Todas vinculadas automaticamente
                      </span>
                    )}
                  </div>
                  <div className="p-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-44 overflow-y-auto">
                    {parsedResult.rawClassNames.map(raw => {
                      const mappedId = classMapping[raw] || '';
                      return (
                        <div
                          key={raw}
                          className={`p-2 rounded-lg border flex items-center gap-2 text-xs ${
                            mappedId
                              ? 'bg-emerald-50/40 border-emerald-200'
                              : 'bg-amber-50/60 border-amber-300'
                          }`}
                        >
                          <span
                            className="font-black text-slate-800 truncate min-w-[68px] max-w-[95px]"
                            title={raw}
                          >
                            {raw}
                          </span>
                          <ArrowRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <select
                            value={mappedId}
                            onChange={e =>
                              setClassMapping(prev => ({ ...prev, [raw]: e.target.value }))
                            }
                            className="flex-1 min-w-0 px-2 py-1 text-[11px] font-semibold bg-white border border-slate-200 rounded-md"
                          >
                            <option value="">— Ignorar —</option>
                            {classes.map(c => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Opções de Importação */}
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5 text-xs">
                <p className="font-black text-slate-800 uppercase text-[11px]">
                  Opções de Aplicação na Grade
                </p>
                <div className="flex flex-wrap gap-4">
                  <label className="flex items-center gap-2 font-semibold text-slate-700 cursor-pointer">
                    <input
                      type="radio"
                      name="importMode"
                      checked={importMode === 'replace'}
                      onChange={() => setImportMode('replace')}
                    />
                    <span>Substituir a grade atual pelas aulas importadas</span>
                  </label>
                  <label className="flex items-center gap-2 font-semibold text-slate-700 cursor-pointer">
                    <input
                      type="radio"
                      name="importMode"
                      checked={importMode === 'merge'}
                      onChange={() => setImportMode('merge')}
                    />
                    <span>Mesclar (manter células existentes onde o arquivo estiver vazio)</span>
                  </label>
                </div>

                <div className="flex flex-wrap gap-4 pt-1 border-t border-slate-200">
                  <label className="flex items-center gap-2 font-semibold text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoRegisterTeachers}
                      onChange={e => setAutoRegisterTeachers(e.target.checked)}
                    />
                    <Users className="w-3.5 h-3.5 text-indigo-600" />
                    <span>Cadastrar professores novos no banco de docentes</span>
                  </label>

                  {(!importAuxSheets || parsedResult.matrixItems.length === 0) && (
                    <label className="flex items-center gap-2 font-semibold text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={generateMatrixFromCells}
                        onChange={e => setGenerateMatrixFromCells(e.target.checked)}
                      />
                      <span>Gerar cargas semanais nas Matrizes a partir deste horário (ativa Conferências)</span>
                    </label>
                  )}
                </div>
              </div>

              {/* Prévia tabular das células */}
              {mappedEntries.length > 0 && (
                <div className="rounded-xl border border-slate-200 overflow-hidden">
                  <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-xs font-black text-slate-800 uppercase">
                      Prévia das Aulas ({filteredPreviewEntries.length})
                    </h4>
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={previewDayFilter}
                        onChange={e => setPreviewDayFilter(e.target.value)}
                        className="px-2 py-1 text-[11px] font-semibold bg-white border border-slate-200 rounded-lg"
                      >
                        <option value="todos">Todos os dias</option>
                        {WEEKDAYS.map(d => (
                          <option key={d.id} value={String(d.id)}>
                            {d.label}
                          </option>
                        ))}
                      </select>
                      <select
                        value={previewClassFilter}
                        onChange={e => setPreviewClassFilter(e.target.value)}
                        className="px-2 py-1 text-[11px] font-semibold bg-white border border-slate-200 rounded-lg"
                      >
                        <option value="todas">Todas as turmas</option>
                        {classes.map(c => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="max-h-56 overflow-y-auto overflow-x-auto">
                    <table className="w-full text-left text-[11px]">
                      <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-500 sticky top-0">
                        <tr>
                          <th className="py-2 px-3">Dia</th>
                          <th className="py-2 px-3">Aula</th>
                          <th className="py-2 px-3">Turma</th>
                          <th className="py-2 px-3">Professor (Disciplina)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredPreviewEntries.slice(0, 80).map((e, idx) => {
                          const dayLabel = WEEKDAYS.find(d => d.id === e.dayOfWeek)?.short || `Dia ${e.dayOfWeek}`;
                          return (
                            <tr key={idx} className="hover:bg-slate-50">
                              <td className="py-1.5 px-3 font-bold text-slate-700">{dayLabel}</td>
                              <td className="py-1.5 px-3 font-mono font-bold text-slate-600">{e.periodNumber}ª</td>
                              <td className="py-1.5 px-3 font-bold text-indigo-700">{e.targetClassName}</td>
                              <td className="py-1.5 px-3 font-semibold text-slate-900">
                                {e.fixedLabel ? (
                                  <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-800 text-[10px] font-black">
                                    FIXA: {e.fixedLabel}
                                  </span>
                                ) : e.teacherName ? (
                                  <span>
                                    <strong>{e.teacherName}</strong>{' '}
                                    <span className="text-slate-600">({e.discipline})</span>
                                  </span>
                                ) : (
                                  <span className="text-slate-600">({e.discipline})</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    {filteredPreviewEntries.length > 80 && (
                      <p className="text-center text-[10px] text-slate-400 py-2">
                        Exibindo 80 de {filteredPreviewEntries.length} aulas mapeadas (todas serão importadas ao confirmar).
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-2 shrink-0">
          <div className="text-[11px] font-semibold text-amber-800">
            {parsedResult && unresolvedTeachersCount > 0 && (
              <span className="flex items-center gap-1">
                <AlertTriangle className="w-3.5 h-3.5" />
                Selecione o nome correspondente para os {unresolvedTeachersCount} professor(es) pendente(s) acima.
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-xs font-bold text-slate-700 cursor-pointer"
            >
              Cancelar
            </button>
            {parsedResult && !isLoading && (
              <button
                type="button"
                onClick={handleConfirm}
                disabled={
                  unresolvedTeachersCount > 0 ||
                  (mappedEntries.length === 0 && (!importAuxSheets || parsedResult.matrixItems.length === 0))
                }
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black flex items-center gap-1.5 shadow-xs cursor-pointer disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>Confirmar e Importar Horário ({mappedEntries.length})</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
