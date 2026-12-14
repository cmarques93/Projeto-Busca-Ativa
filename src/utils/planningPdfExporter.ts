import { jsPDF } from 'jspdf';
import { PlanningDocument, School } from '../types';
import { BIMESTER_LABELS, formatIsoDateLongPt, isSaebApplicableDiscipline } from './planningUtils';
import {
  buildValidationQrPayload,
  formatShortAuthenticityCode,
  formatValidationDateTimeBr,
  formatValidationProtocolCode,
  generatePlanningValidationSignature,
  generateValidationQrDataUrl,
  resolveValidatorRoleLabel,
} from './planningSignature';
import { registrarAuditoria } from '../lib/auditService';

function sanitizeFilePart(s: string): string {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 45);
}

async function applyPdfAuthenticationFooterAndWatermark(
  pdf: jsPDF,
  docData: PlanningDocument,
  school: School | undefined,
  margin: number
): Promise<void> {
  const total = pdf.getNumberOfPages();
  const schoolName = school?.name || 'Unidade Escolar';
  const isValidated = docData.status === 'validado';

  if (isValidated) {
    const validatorName = docData.validadoPor || 'Coordenação Pedagógica';
    const validatorRoleLabel = resolveValidatorRoleLabel(docData.validadoPorRole);
    const validatedAtIso = docData.validadoEm || docData.atualizadoEm || new Date().toISOString();

    let hashSha256 = docData.validacaoHashSha256 || '';
    let shortCode = docData.validacaoCodigoCurto || '';
    let protocolCode = docData.validacaoProtocolo || '';

    if (!hashSha256 || !shortCode || !protocolCode) {
      const computed = await generatePlanningValidationSignature({
        doc: docData,
        validatorName,
        validatorRole: validatorRoleLabel,
        validatedAtIso,
      });
      hashSha256 = hashSha256 || computed.hashSha256;
      shortCode = shortCode || formatShortAuthenticityCode(hashSha256);
      protocolCode = protocolCode || formatValidationProtocolCode(docData.anoLetivo, hashSha256);
    }

    const qrPayload = buildValidationQrPayload({
      doc: docData,
      school,
      shortCode,
      protocolCode,
      validatorName,
      validatorRoleLabel,
      validatedAtIso,
    });
    let qrDataUrl = '';
    try {
      qrDataUrl = await generateValidationQrDataUrl(qrPayload);
    } catch {
      qrDataUrl = '';
    }

    const validatedAtBr = formatValidationDateTimeBr(validatedAtIso);

    for (let i = 1; i <= total; i++) {
      pdf.setPage(i);
      const pageW = pdf.internal.pageSize.getWidth();
      const pageH = pdf.internal.pageSize.getHeight();
      const boxW = pageW - margin * 2;
      const boxH = 19.5;
      const boxY = pageH - 26.2;
      const qrSize = 16.5;
      const textMaxW = boxW - (qrDataUrl ? qrSize + 8 : 6);

      // Caixa do selo oficial de autenticidade
      pdf.setFillColor(248, 250, 252);
      pdf.setDrawColor(148, 163, 184);
      pdf.setLineWidth(0.28);
      pdf.rect(margin, boxY, boxW, boxH, 'FD');

      // Filete lateral verde-esmeralda discreto indicando documento validado
      pdf.setFillColor(5, 150, 105);
      pdf.rect(margin, boxY, 1.5, boxH, 'F');

      const tx = margin + 3.8;
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(6.8);
      pdf.setTextColor(4, 120, 87);
      pdf.text(
        'SELO OFICIAL DE VALIDAÇÃO DIGITAL — ASSINATURA ELETRÔNICA SHA-256 (DISPENSA ASSINATURA FÍSICA)',
        tx,
        boxY + 4.2,
        { maxWidth: textMaxW }
      );

      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(7.3);
      pdf.setTextColor(15, 23, 42);
      pdf.text(
        `Professor(a): ${docData.professorNome || '-'}   |   Validador (${validatorRoleLabel}): ${validatorName}`,
        tx,
        boxY + 8.6,
        { maxWidth: textMaxW }
      );

      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(6.9);
      pdf.setTextColor(51, 65, 85);
      pdf.text(
        `Validado em: ${validatedAtBr}   |   Protocolo: ${protocolCode}   |   Ano Letivo ${docData.anoLetivo}`,
        tx,
        boxY + 12.8,
        { maxWidth: textMaxW }
      );

      pdf.setFont('courier', 'bold');
      pdf.setFontSize(7.1);
      pdf.setTextColor(15, 23, 42);
      pdf.text(
        `Autenticidade SHA-256: ${shortCode}`,
        tx,
        boxY + 16.9,
        { maxWidth: textMaxW }
      );

      if (qrDataUrl) {
        pdf.addImage(qrDataUrl, 'PNG', margin + boxW - qrSize - 1.8, boxY + 1.5, qrSize, qrSize);
      }

      // Linha inferior com escola e numeração de página
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(7);
      pdf.setTextColor(100, 116, 139);
      pdf.text(`${schoolName}  •  Documento validado eletronicamente`, margin, pageH - 3.2);
      pdf.text(`Página ${i} de ${total}`, pageW - margin, pageH - 3.2, { align: 'right' });
    }
    return;
  }

  // Documento não validado: marca d'água discreta em todas as páginas
  for (let i = 1; i <= total; i++) {
    pdf.setPage(i);
    const pageW = pdf.internal.pageSize.getWidth();
    const pageH = pdf.internal.pageSize.getHeight();
    const isLandscape = pageW > pageH;

    try {
      const anyPdf = pdf as any;
      if (typeof anyPdf.saveGraphicsState === 'function' && typeof anyPdf.GState === 'function') {
        anyPdf.saveGraphicsState();
        anyPdf.setGState(new anyPdf.GState({ opacity: 0.13 }));
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(isLandscape ? 23 : 17.5);
        pdf.setTextColor(71, 85, 105);
        pdf.text(
          'DOCUMENTO EM RASCUNHO / AGUARDANDO VALIDAÇÃO',
          pageW / 2,
          pageH / 2,
          { align: 'center', angle: isLandscape ? 28 : 40 }
        );
        anyPdf.restoreGraphicsState();
      } else {
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(isLandscape ? 20 : 15);
        pdf.setTextColor(203, 213, 225);
        pdf.text(
          'DOCUMENTO EM RASCUNHO / AGUARDANDO VALIDAÇÃO',
          pageW / 2,
          pageH / 2,
          { align: 'center', angle: isLandscape ? 28 : 40 }
        );
      }
    } catch {
      // Fallback silencioso
    }

    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.5);
    pdf.setTextColor(100, 116, 139);
    pdf.text(
      `${schoolName}  •  DOCUMENTO EM RASCUNHO / AGUARDANDO VALIDAÇÃO`,
      margin,
      pageH - 5.5
    );
    pdf.text(`Página ${i} de ${total}`, pageW - margin, pageH - 5.5, { align: 'right' });
  }
}

// =========================================================================
// 1. PLANO DE ENSINO (A4 Paisagem — 6 colunas fiéis ao modelo oficial)
// =========================================================================
export async function exportPlanoEnsinoPdf(docData: PlanningDocument, school?: School): Promise<void> {
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  const margin = 10;
  const contentW = pageW - margin * 2;
  const bottomSafeMargin = docData.status === 'validado' ? 29.5 : 15;
  const schoolName = school?.name || 'Unidade Escolar';
  const bimLabel = BIMESTER_LABELS[docData.bimestre] || docData.bimestre;
  const payload = docData.planoEnsino;

  // Cabeçalho oficial (caixa contornada)
  const headerH = 26;
  pdf.setDrawColor(30, 41, 59);
  pdf.setLineWidth(0.35);
  pdf.rect(margin, margin, contentW, headerH);

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(12);
  pdf.setTextColor(15, 23, 42);
  pdf.text(`Plano de Ensino ${docData.anoLetivo} - ${schoolName}`, margin + 4, margin + 7);

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(9.5);
  const periodoTexto =
    payload?.periodoInicio && payload?.periodoFim
      ? `${bimLabel} - ${formatIsoDateLongPt(payload.periodoInicio)} até ${formatIsoDateLongPt(payload.periodoFim)}`
      : bimLabel;
  pdf.text(periodoTexto, margin + 4, margin + 12.5);
  pdf.text(`Componente Curricular: ${docData.componenteCurricular || '-'}`, margin + 4, margin + 17.5);
  pdf.text(`Sala: ${docData.turmaNome || docData.anoSerie || '-'}   |   Professor: ${docData.professorNome || '-'}`, margin + 4, margin + 22.5);

  // Marca direita (Secretaria de Educação / Rede)
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(9);
  pdf.setTextColor(51, 65, 85);
  pdf.text(school?.network || 'Secretaria da Educação', pageW - margin - 4, margin + 9, { align: 'right' });
  pdf.setFontSize(11);
  pdf.setTextColor(15, 23, 42);
  pdf.text('SÃO PAULO', pageW - margin - 4, margin + 15, { align: 'right' });
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(7.5);
  pdf.text('GOVERNO DO ESTADO', pageW - margin - 4, margin + 19.5, { align: 'right' });

  // Tabela 6 colunas exatas
  const cols = [
    { key: 'aula', label: 'Aula', w: 16, align: 'center' as const },
    { key: 'data', label: 'Data Prevista', w: 30, align: 'left' as const },
    { key: 'conteudo', label: 'Conteúdo', w: 50, align: 'left' as const },
    { key: 'estrategias', label: 'Estratégias Didáticas', w: 68, align: 'left' as const },
    { key: 'recursos', label: 'Recursos Pedagógicos', w: 48, align: 'left' as const },
    { key: 'avaliacao', label: 'Como verificar se o objetivo foi cumprido (Avaliação)', w: contentW - 212, align: 'left' as const },
  ];

  let y = margin + headerH;

  const drawTableHeader = (startY: number) => {
    const h = 10;
    pdf.setFillColor(241, 245, 249);
    pdf.rect(margin, startY, contentW, h, 'FD');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(8.5);
    pdf.setTextColor(15, 23, 42);
    let x = margin;
    for (const col of cols) {
      pdf.rect(x, startY, col.w, h);
      const lines = pdf.splitTextToSize(col.label, col.w - 3);
      pdf.text(lines, x + col.w / 2, startY + (lines.length > 1 ? 4 : 6.2), { align: 'center' });
      x += col.w;
    }
    return startY + h;
  };

  y = drawTableHeader(y);

  const saebApplicable = isSaebApplicableDiscipline(docData.componenteCurricular);
  const rows = payload?.linhas || [];
  for (const row of rows) {
    const isMarco = Boolean(row.isAvaliacaoMarco);
    pdf.setFont('helvetica', isMarco ? 'bold' : 'normal');
    pdf.setFontSize(8.2);

    const focusTags: string[] = [];
    if (row.focoSaresp) focusTags.push('SARESP');
    if (saebApplicable && row.focoSaeb) focusTags.push('SAEB');
    if (row.focoProvaPaulista) focusTags.push('Prova Paulista');

    let avaliacaoCell = row.avaliacao || '';
    if (focusTags.length > 0 && !avaliacaoCell.includes('[Foco:')) {
      const prefix = `[Foco: ${focusTags.join(' · ')}]`;
      avaliacaoCell = avaliacaoCell ? `${prefix}\n${avaliacaoCell}` : prefix;
    }

    const aulaLabel = isMarco
      ? '—'
      : row.aulaNumero
        ? /^aula/i.test(row.aulaNumero.trim())
          ? row.aulaNumero.trim()
          : `Aula ${row.aulaNumero.trim()}`
        : '';

    const cellValues = [
      aulaLabel,
      row.dataPrevista || '',
      row.conteudo || '',
      row.estrategiasDidaticas || '',
      row.recursosPedagogicos || '',
      avaliacaoCell,
    ];

    const wrapped = cellValues.map((val, idx) =>
      pdf.splitTextToSize(val, cols[idx].w - 3.5)
    );
    const maxLines = Math.max(1, ...wrapped.map(lines => lines.length));
    const rowH = Math.max(9, maxLines * 4 + 4);

    if (y + rowH > pageH - bottomSafeMargin) {
      pdf.addPage();
      y = drawTableHeader(margin);
      pdf.setFont('helvetica', isMarco ? 'bold' : 'normal');
      pdf.setFontSize(8.2);
    }

    if (isMarco) {
      pdf.setFillColor(254, 249, 195);
      pdf.rect(margin, y, contentW, rowH, 'F');
    }

    let x = margin;
    pdf.setTextColor(15, 23, 42);
    for (let i = 0; i < cols.length; i++) {
      pdf.rect(x, y, cols[i].w, rowH);
      const textX = cols[i].align === 'center' ? x + cols[i].w / 2 : x + 1.8;
      pdf.text(wrapped[i], textX, y + 4.5, { align: cols[i].align });
      x += cols[i].w;
    }
    y += rowH;
  }

  await applyPdfAuthenticationFooterAndWatermark(pdf, docData, school, margin);
  const fileName = `Plano_de_Ensino_${docData.anoLetivo}_${docData.bimestre}_${sanitizeFilePart(docData.componenteCurricular)}_${sanitizeFilePart(docData.turmaNome || docData.anoSerie)}.pdf`;
  void registrarAuditoria(
    'EXPORTOU_PDF',
    'planejamento_pedagogico',
    docData.id,
    `Exportação em PDF do Plano de Ensino (${docData.componenteCurricular} • ${docData.turmaNome || docData.anoSerie} • ${docData.bimestre}/${docData.anoLetivo}${docData.status === 'validado' && docData.validacaoCodigoCurto ? ` • SHA-256: ${docData.validacaoCodigoCurto}` : ' • Rascunho/Aguardando validação'}).`
  );
  pdf.save(fileName);
}

// =========================================================================
// 2. PLANO DE AULA QUINZENAL (A4 Retrato — Modelo Oficial Completo)
// =========================================================================
export async function exportPlanoAulaQuinzenalPdf(docData: PlanningDocument, school?: School): Promise<void> {
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  const margin = 12;
  const contentW = pageW - margin * 2;
  const bottomSafeMargin = docData.status === 'validado' ? 29.5 : 14;
  const schoolName = school?.name || 'Unidade Escolar';
  const bimLabel = BIMESTER_LABELS[docData.bimestre] || docData.bimestre;
  const p = docData.planoAulaQuinzenal;

  let y = 12;

  // Cabeçalho institucional superior
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(9.5);
  pdf.setTextColor(15, 23, 42);
  pdf.text(school?.network || 'Secretaria de Educação — Governo do Estado de São Paulo', pageW / 2, y, { align: 'center' });
  y += 4.5;
  pdf.setFontSize(11);
  pdf.text(schoolName.toUpperCase(), pageW / 2, y, { align: 'center' });
  if (school?.address || school?.phone) {
    y += 4;
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8);
    pdf.setTextColor(71, 85, 105);
    pdf.text([school.address, school.phone].filter(Boolean).join('  |  '), pageW / 2, y, { align: 'center' });
  }
  y += 7;

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(12);
  pdf.setTextColor(15, 23, 42);
  pdf.text(
    `Plano de Aula ${docData.anoLetivo} - Professor(a) ${docData.professorNome} - ${docData.componenteCurricular} - ${docData.turmaNome || docData.anoSerie}`,
    pageW / 2,
    y,
    { align: 'center', maxWidth: contentW }
  );
  y += 8;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageH - bottomSafeMargin) {
      pdf.addPage();
      y = 14;
    }
  };

  // Faixa de título creme/âmbar suave fiel ao PDF
  const drawSectionBanner = (title: string) => {
    ensureSpace(16);
    pdf.setFillColor(254, 243, 219);
    pdf.setDrawColor(51, 65, 85);
    pdf.setLineWidth(0.28);
    pdf.rect(margin, y, contentW, 7, 'FD');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(9);
    pdf.setTextColor(15, 23, 42);
    pdf.text(title, pageW / 2, y + 4.8, { align: 'center' });
    y += 7;
  };

  const drawTextBlock = (text: string) => {
    const clean = (text || '—').trim();
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8.8);
    pdf.setTextColor(30, 41, 59);
    const lines = pdf.splitTextToSize(clean, contentW - 6);
    const lineH = 4.3;
    let idx = 0;

    while (idx < lines.length) {
      const availH = pageH - bottomSafeMargin - y;
      const maxLinesHere = Math.max(2, Math.floor((availH - 5) / lineH));
      const chunk = lines.slice(idx, idx + maxLinesHere);
      const boxH = Math.max(9, chunk.length * lineH + 5);
      pdf.setDrawColor(51, 65, 85);
      pdf.setLineWidth(0.28);
      pdf.rect(margin, y, contentW, boxH);
      pdf.text(chunk, margin + 3, y + 4.8);
      y += boxH;
      idx += chunk.length;
      if (idx < lines.length) {
        pdf.addPage();
        y = 14;
      }
    }
  };

  // Quadro de cabeçalho Quinzenal
  drawSectionBanner(`Plano de Aula Quinzenal ${docData.anoLetivo} — ${p?.quinzenaNumero || 1}ª Quinzena`);

  const metaRows = [
    [`Componente Curricular: ${docData.componenteCurricular || '-'}`, bimLabel],
    [`Professor(a): ${docData.professorNome || '-'}`, `Número de Aulas Previstas: ${p?.numeroAulasPrevistas || '-'}`],
    [`Ano/Série / Turma: ${docData.turmaNome || docData.anoSerie || '-'}`, `Período (data): ${p?.periodoData || '-'}`],
  ];
  const leftW = contentW * 0.62;
  const rightW = contentW - leftW;
  for (const [l, r] of metaRows) {
    pdf.setDrawColor(51, 65, 85);
    pdf.rect(margin, y, leftW, 7.5);
    pdf.rect(margin + leftW, y, rightW, 7.5);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(8.5);
    pdf.setTextColor(15, 23, 42);
    pdf.text(l, margin + 2.5, y + 5);
    pdf.text(r, margin + leftW + 2.5, y + 5);
    y += 7.5;
  }

  drawSectionBanner('Aprendizagem Essencial');
  drawTextBlock(p?.aprendizagemEssencial || '');

  drawSectionBanner('Habilidades de conhecimento prévio');
  drawTextBlock(p?.habilidadesPrevias || '');

  const titulosAulas = (p?.aulasDesenvolvimento || [])
    .map(a => `AULA ${a.aulaNumero}: ${a.titulo}`)
    .join('\n');
  drawSectionBanner('Número e títulos das aulas');
  drawTextBlock(titulosAulas);

  const objetivosAulas = (p?.aulasDesenvolvimento || [])
    .map(a => `AULA ${a.aulaNumero}: ${a.objetivos || '—'}`)
    .join('\n\n');
  drawSectionBanner('Objetivos de aprendizagem');
  drawTextBlock(objetivosAulas);

  drawSectionBanner('Estratégias');
  drawTextBlock(p?.estrategias || '');

  drawSectionBanner('Desenvolvimento');
  const saebApplicableQuinzenal = isSaebApplicableDiscipline(docData.componenteCurricular);
  const devBlocks: string[] = [];
  for (const aula of p?.aulasDesenvolvimento || []) {
    const badges: string[] = [];
    if (aula.cobrancaSaresp) badges.push('[AULA COM COBRANÇA NO SARESP]');
    if ((saebApplicableQuinzenal || aula.descritorSaeb) && aula.cobrancaSaeb) {
      badges.push('[AULA COM COBRANÇA NO SAEB]');
    }
    if (aula.cobrancaProvaPaulista) badges.push('[PROVA PAULISTA]');
    const lines: string[] = [];
    lines.push(`AULA ${aula.aulaNumero}: ${aula.titulo} ${badges.join(' ')}`.trim());
    if (aula.descritorSaresp) lines.push(`Descritor SARESP Vinculado: ${aula.descritorSaresp}`);
    if (aula.descritorSaeb && (saebApplicableQuinzenal || aula.cobrancaSaeb)) {
      lines.push(`Descritor SAEB Vinculado: ${aula.descritorSaeb}`);
    }
    if (aula.descritorProvaPaulista) lines.push(`Descritor Prova Paulista: ${aula.descritorProvaPaulista}`);
    if (aula.habilidadePaulista) lines.push(`Habilidade do Currículo Paulista: ${aula.habilidadePaulista}`);
    for (const etapa of aula.etapas || []) {
      lines.push('');
      lines.push(`${etapa.titulo}${etapa.tempoSugerido ? ` (Tempo sugerido: ${etapa.tempoSugerido})` : ''}`);
      if (etapa.topicos) lines.push(etapa.topicos);
    }
    devBlocks.push(lines.join('\n'));
  }
  drawTextBlock(devBlocks.join('\n\n------------------------------------------------------------\n\n'));

  drawSectionBanner('Avaliação');
  drawTextBlock(p?.avaliacao || '');

  drawSectionBanner('Adaptação curricular');
  drawTextBlock(p?.adaptacaoCurricular || '');

  await applyPdfAuthenticationFooterAndWatermark(pdf, docData, school, margin);
  const fileName = `Plano_de_Aula_Q${p?.quinzenaNumero || 1}_${docData.anoLetivo}_${docData.bimestre}_${sanitizeFilePart(docData.componenteCurricular)}_${sanitizeFilePart(docData.turmaNome || docData.anoSerie)}.pdf`;
  void registrarAuditoria(
    'EXPORTOU_PDF',
    'planejamento_pedagogico',
    docData.id,
    `Exportação em PDF do Plano de Aula Quinzenal (${docData.componenteCurricular} • ${docData.turmaNome || docData.anoSerie} • ${docData.bimestre}/${docData.anoLetivo}${docData.status === 'validado' && docData.validacaoCodigoCurto ? ` • SHA-256: ${docData.validacaoCodigoCurto}` : ' • Rascunho/Aguardando validação'}).`
  );
  pdf.save(fileName);
}

export async function exportPlanningDocumentPdf(docData: PlanningDocument, school?: School): Promise<void> {
  if (docData.tipo === 'plano_ensino') {
    await exportPlanoEnsinoPdf(docData, school);
  } else {
    await exportPlanoAulaQuinzenalPdf(docData, school);
  }
}
