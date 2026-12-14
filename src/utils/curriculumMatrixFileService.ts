import * as XLSX from 'xlsx';
import {
  type TabularCurriculumParseResult,
  parseTabularCurriculumSheets,
} from './curriculumPdfCore';
import { extractTabularCurriculumFromPdfInBrowser } from './browserPdfEngine';

export interface MatrixTemplateRowDef {
  area: string;
  componente: string;
  /** Valores por série ('' indica 0 / não ofertado naquela série) */
  aulas: Array<number | ''>;
}

export const EF_SERIES_HEADERS = ['6º Ano', '7º Ano', '8º Ano', '9º Ano'] as const;
export const EM_SERIES_HEADERS = ['1ª Série', '2ª Série', '3ª Série'] as const;

export const EF_OFFICIAL_FOOTNOTE =
  '* Ensino Religioso: oferta obrigatória pela escola e matrícula facultativa ao estudante (Art. 33 da LDB / Resolução SEDUC-SP), não contabilizado na carga obrigatória de 40 aulas semanais.';

export const EM_OFFICIAL_FOOTNOTE =
  '* Células em branco correspondem a 0 aulas semanais na respectiva série. "Língua Inglesa" (FGB) e "Inglês (Itinerário)" são preservados como componentes distintos (40 aulas semanais · PEI 9h).';

/**
 * Matriz Padrão SEDUC PEI 9h — Ensino Fundamental (Anos Finais)
 * 19 componentes · 40 aulas semanais em cada ano (6º ao 9º Ano)
 */
export const SEDUC_PEI_9H_EF_ROWS: MatrixTemplateRowDef[] = [
  { area: 'Linguagens', componente: 'Língua Portuguesa', aulas: [4, 4, 4, 4] },
  { area: 'Linguagens', componente: 'Língua Inglesa', aulas: [2, 2, 2, 2] },
  { area: 'Linguagens', componente: 'Arte', aulas: [2, 2, 2, 2] },
  { area: 'Linguagens', componente: 'Educação Física', aulas: [2, 2, 2, 2] },
  { area: 'Matemática', componente: 'Matemática', aulas: [4, 4, 4, 4] },
  { area: 'Ciências da Natureza', componente: 'Ciências', aulas: [4, 4, 4, 4] },
  { area: 'Ciências Humanas', componente: 'História', aulas: [3, 3, 3, 3] },
  { area: 'Ciências Humanas', componente: 'Geografia', aulas: [3, 3, 3, 3] },
  { area: 'Ensino Religioso', componente: 'Ensino Religioso*', aulas: ['', '', '', ''] },
  { area: 'Parte Diversificada', componente: 'Redação e Leitura', aulas: [2, 2, 2, 2] },
  { area: 'Parte Diversificada', componente: 'Educação Financeira', aulas: [1, 1, 1, 1] },
  { area: 'Parte Diversificada', componente: 'Tecnologia e Inovação', aulas: [2, 2, 2, 2] },
  { area: 'Parte Diversificada', componente: 'Projeto de Vida', aulas: [2, 2, 2, 2] },
  { area: 'Parte Diversificada', componente: 'Eletivas', aulas: [2, 2, 2, 2] },
  {
    area: 'Parte Diversificada',
    componente: 'Orientação de Estudos - Língua Portuguesa',
    aulas: [2, 2, 2, 2],
  },
  {
    area: 'Parte Diversificada',
    componente: 'Orientação de Estudos - Matemática',
    aulas: [2, 2, 2, 2],
  },
  { area: 'Parte Diversificada', componente: 'Práticas Experimentais', aulas: [1, 1, 1, 1] },
  { area: 'Parte Diversificada', componente: 'Protagonismo Juvenil', aulas: [1, 1, 1, 1] },
  { area: 'Parte Diversificada', componente: 'Clube Juvenil / Tutoria', aulas: [1, 1, 1, 1] },
];

/**
 * Matriz Padrão SEDUC PEI 9h — Ensino Médio
 * 28 componentes · 40 aulas semanais em cada série (1ª à 3ª Série)
 * Preserva integralmente a distinção entre "Língua Inglesa" e "Inglês (Itinerário)"
 */
export const SEDUC_PEI_9H_EM_ROWS: MatrixTemplateRowDef[] = [
  { area: 'Linguagens', componente: 'Língua Portuguesa', aulas: [4, 4, 4] },
  { area: 'Linguagens', componente: 'Língua Inglesa', aulas: [2, 2, 2] },
  { area: 'Linguagens', componente: 'Arte', aulas: [2, '', ''] },
  { area: 'Linguagens', componente: 'Educação Física', aulas: [2, 2, 2] },
  { area: 'Matemática', componente: 'Matemática', aulas: [4, 4, 4] },
  { area: 'Ciências da Natureza', componente: 'Biologia', aulas: [2, 2, ''] },
  { area: 'Ciências da Natureza', componente: 'Física', aulas: [2, 2, ''] },
  { area: 'Ciências da Natureza', componente: 'Química', aulas: [2, 2, ''] },
  { area: 'Ciências Humanas', componente: 'História', aulas: [2, 2, ''] },
  { area: 'Ciências Humanas', componente: 'Geografia', aulas: [2, 2, ''] },
  { area: 'Ciências Humanas', componente: 'Filosofia', aulas: [2, '', ''] },
  { area: 'Ciências Humanas', componente: 'Sociologia', aulas: ['', 2, ''] },
  { area: 'Linguagens', componente: 'Redação e Leitura', aulas: [2, 2, 2] },
  { area: 'Parte Diversificada', componente: 'Projeto de Vida', aulas: [2, 2, 2] },
  { area: 'Parte Diversificada', componente: 'Educação Financeira', aulas: [2, '', ''] },
  { area: 'Parte Diversificada', componente: 'Tecnologia e Inovação', aulas: [2, '', ''] },
  { area: 'Parte Diversificada', componente: 'Eletivas', aulas: [2, 2, 2] },
  {
    area: 'Parte Diversificada',
    componente: 'Orientação de Estudos - Língua Portuguesa',
    aulas: [2, 2, 2],
  },
  {
    area: 'Parte Diversificada',
    componente: 'Orientação de Estudos - Matemática',
    aulas: [2, 2, 2],
  },
  { area: 'Itinerário Formativo', componente: 'Inglês (Itinerário)', aulas: ['', '', 2] },
  { area: 'Itinerário Formativo', componente: 'Oratória e Liderança', aulas: ['', 2, ''] },
  { area: 'Itinerário Formativo', componente: 'Empreendedorismo', aulas: ['', 2, 2] },
  { area: 'Itinerário Formativo', componente: 'Programação e Robótica', aulas: ['', 2, 2] },
  { area: 'Itinerário Formativo', componente: 'Aprofundamento em Biologia', aulas: ['', '', 2] },
  { area: 'Itinerário Formativo', componente: 'Aprofundamento em Física', aulas: ['', '', 2] },
  { area: 'Itinerário Formativo', componente: 'Aprofundamento em Química', aulas: ['', '', 2] },
  {
    area: 'Itinerário Formativo',
    componente: 'Aprofundamento em História e Geografia',
    aulas: ['', '', 4],
  },
  { area: 'Itinerário Formativo', componente: 'Práticas Experimentais', aulas: ['', '', 2] },
];

function sumSeriesAulas(defs: MatrixTemplateRowDef[], seriesIndex: number): number {
  let total = 0;
  for (const def of defs) {
    const val = def.aulas[seriesIndex];
    if (typeof val === 'number') {
      total += val;
    }
  }
  return total;
}

function buildMatrixSheetRows(
  seriesHeaders: readonly string[],
  defs: MatrixTemplateRowDef[],
  footnote: string
): unknown[][] {
  const header: unknown[] = ['Área de Conhecimento', 'Componente Curricular', ...seriesHeaders];
  const body: unknown[][] = defs.map(def => [def.area, def.componente, ...def.aulas]);
  const totals: unknown[] = [
    'TOTAL',
    'Carga Horária Semanal (PEI 9h)',
    ...seriesHeaders.map((_, idx) => sumSeriesAulas(defs, idx)),
  ];
  return [header, ...body, totals, [], [footnote]];
}

function buildStyledWorksheet(
  seriesHeaders: readonly string[],
  defs: MatrixTemplateRowDef[],
  footnote: string
): XLSX.WorkSheet {
  const aoa = buildMatrixSheetRows(seriesHeaders, defs, footnote);
  const ws = XLSX.utils.aoa_to_sheet(aoa);

  // Substitui os valores numéricos da linha TOTAL por fórmulas reais =SUM(...) do Excel
  const firstDataRowExcel = 2; // linha 1 = cabeçalho
  const lastDataRowExcel = defs.length + 1;
  const totalRowZeroIdx = defs.length + 1;

  for (let i = 0; i < seriesHeaders.length; i++) {
    const colZeroIdx = 2 + i;
    const colLetter = XLSX.utils.encode_col(colZeroIdx);
    const cellAddr = XLSX.utils.encode_cell({ r: totalRowZeroIdx, c: colZeroIdx });
    const cachedSum = sumSeriesAulas(defs, i);
    ws[cellAddr] = {
      t: 'n',
      f: `SUM(${colLetter}${firstDataRowExcel}:${colLetter}${lastDataRowExcel})`,
      v: cachedSum,
    };
  }

  // Larguras otimizadas de coluna para visualização limpa em Excel/LibreOffice/Sheets
  ws['!cols'] = [
    { wch: 24 }, // Área de Conhecimento
    { wch: 42 }, // Componente Curricular
    ...seriesHeaders.map(() => ({ wch: 13 })),
  ];

  // Altura confortável das linhas (cabeçalho + total)
  ws['!rows'] = [{ hpt: 24 }];

  // Mescla nota de rodapé ao longo de todas as colunas da tabela
  const footnoteRowZeroIdx = defs.length + 3;
  ws['!merges'] = [
    {
      s: { r: footnoteRowZeroIdx, c: 0 },
      e: { r: footnoteRowZeroIdx, c: 1 + seriesHeaders.length },
    },
  ];

  // Filtro automático no cabeçalho até a última linha de componentes
  const lastColLetter = XLSX.utils.encode_col(1 + seriesHeaders.length);
  ws['!autofilter'] = {
    ref: `A1:${lastColLetter}${lastDataRowExcel}`,
  };

  return ws;
}

/**
 * Gera e baixa a planilha Excel oficial padronizada (.xlsx) com 2 abas:
 * - "Ensino Fundamental" (19 componentes · 6º ao 9º Ano · 40 aulas/sem · fórmula TOTAL + nota Ensino Religioso)
 * - "Ensino Médio" (28 componentes · 1ª à 3ª Série · 40 aulas/sem · fórmula TOTAL + distinção Inglês)
 */
export function downloadCurriculumMatrixTemplateXlsx(anoLetivo?: number): void {
  const wb = XLSX.utils.book_new();

  const wsEf = buildStyledWorksheet(EF_SERIES_HEADERS, SEDUC_PEI_9H_EF_ROWS, EF_OFFICIAL_FOOTNOTE);
  const wsEm = buildStyledWorksheet(EM_SERIES_HEADERS, SEDUC_PEI_9H_EM_ROWS, EM_OFFICIAL_FOOTNOTE);

  XLSX.utils.book_append_sheet(wb, wsEf, 'Ensino Fundamental');
  XLSX.utils.book_append_sheet(wb, wsEm, 'Ensino Médio');

  const suffix = anoLetivo ? `_${anoLetivo}` : '';
  XLSX.writeFile(wb, `Modelo_Matriz_Curricular_PEI_9h${suffix}.xlsx`);
}

/**
 * Gera o resultado pronto para preview/confirmação dos modelos rápidos oficiais:
 * - "Padrão SEDUC PEI 9h - EF" (19 componentes, 6º ao 9º Ano, 40 aulas/sem)
 * - "Padrão SEDUC PEI 9h - EM" (28 componentes, 1ª à 3ª Série, 40 aulas/sem)
 */
export function buildCurriculumPresetParseResult(
  stage: 'EF' | 'EM',
  anoLetivo: number,
  schoolId?: string
): TabularCurriculumParseResult {
  if (stage === 'EF') {
    return parseTabularCurriculumSheets(
      [
        {
          name: 'Ensino Fundamental',
          rows: buildMatrixSheetRows(EF_SERIES_HEADERS, SEDUC_PEI_9H_EF_ROWS, EF_OFFICIAL_FOOTNOTE),
        },
      ],
      'Padrão SEDUC PEI 9h - EF',
      anoLetivo,
      schoolId
    );
  }

  return parseTabularCurriculumSheets(
    [
      {
        name: 'Ensino Médio',
        rows: buildMatrixSheetRows(EM_SERIES_HEADERS, SEDUC_PEI_9H_EM_ROWS, EM_OFFICIAL_FOOTNOTE),
      },
    ],
    'Padrão SEDUC PEI 9h - EM',
    anoLetivo,
    schoolId
  );
}

/**
 * Parser CSV robusto (detecta ';' ou ',', respeita aspas e remove BOM UTF-8).
 */
function parseCsvTextToMatrixRows(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const firstNonEmptyLine =
    clean.split(/\r?\n/).find(line => line.trim().length > 0) || '';
  const semiCount = (firstNonEmptyLine.match(/;/g) || []).length;
  const commaCount = (firstNonEmptyLine.match(/,/g) || []).length;
  const delimiter = semiCount >= commaCount && semiCount > 0 ? ';' : ',';

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentField.trim());
      currentField = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i += 1;
      currentRow.push(currentField.trim());
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else if (ch === '\n') {
      currentRow.push(currentField.trim());
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    rows.push(currentRow);
  }

  return rows;
}

/**
 * Lê arquivos .xlsx, .xls, .csv ou .pdf tabular no layout padronizado:
 * "Área de Conhecimento | Componente Curricular | [Anos/Séries]"
 */
export async function parseCurriculumMatrixFile(
  file: File,
  anoLetivo: number,
  schoolId?: string
): Promise<TabularCurriculumParseResult> {
  const lowerName = file.name.toLowerCase();

  if (lowerName.endsWith('.pdf')) {
    return extractTabularCurriculumFromPdfInBrowser(file, file.name, anoLetivo, schoolId);
  }

  if (lowerName.endsWith('.csv') || lowerName.endsWith('.txt')) {
    const text = await file.text();
    const rows = parseCsvTextToMatrixRows(text);
    const sheetLabel = file.name.replace(/\.(csv|txt)$/i, '') || 'CSV';
    return parseTabularCurriculumSheets(
      [{ name: sheetLabel, rows }],
      file.name,
      anoLetivo,
      schoolId
    );
  }

  if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls')) {
    const buffer = await file.arrayBuffer();
    const workbook = XLSX.read(buffer, { type: 'array' });
    const sheets = workbook.SheetNames.map(sheetName => {
      const ws = workbook.Sheets[sheetName];
      const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, {
        header: 1,
        defval: '',
        raw: true,
      });
      return { name: sheetName, rows };
    });
    return parseTabularCurriculumSheets(sheets, file.name, anoLetivo, schoolId);
  }

  throw new Error(
    'Formato não suportado. Selecione um arquivo .xlsx, .csv ou .pdf no padrão da Matriz Curricular.'
  );
}
