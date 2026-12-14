import { jsPDF } from 'jspdf';
import type {
  EducacaoEspecialPlano,
  School,
  Student,
} from '../types';
import { getStudentDuaSummary } from './studentRiskUtils';
import { formatDateBr } from './dateUtils';

function sanitizeSlug(text: string): string {
  return String(text || 'documento')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase()
    .slice(0, 48);
}

const META_STATUS_LABEL: Record<string, string> = {
  atingida: 'Atingida',
  em_andamento: 'Em andamento',
  revisar: 'Revisar estratégia',
};

const PLANO_STATUS_LABEL: Record<string, string> = {
  ativo: 'Ativo',
  em_revisao: 'Em revisão',
  concluido: 'Concluído',
};

const BIMESTRE_LABEL: Record<string, string> = {
  '1B': '1º Bimestre',
  '2B': '2º Bimestre',
  '3B': '3º Bimestre',
  '4B': '4º Bimestre',
};

/**
 * 1. Plano PAEE (PDF)
 * Documento pedagógico oficial com cabeçalho da escola, perfil pedagógico,
 * apoios, adaptações DUA, metas bimestrais, cronograma AEE e 4 assinaturas.
 * Conformidade LGPD/ECA: foco estritamente pedagógico (sem laudos médicos).
 */
export function exportPlanoPaeePdf(params: {
  school?: School | null;
  plano: EducacaoEspecialPlano;
  student?: Student | null;
  anoLetivo: number;
}): void {
  const { school, plano, student, anoLetivo } = params;

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 15;
  const maxWidth = pageWidth - margin * 2;

  const drawHeader = () => {
    doc.setFillColor(49, 46, 129); // indigo-900 / institucional inclusão
    doc.rect(0, 0, pageWidth, 24, 'F');

    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text((school?.name || 'UNIDADE ESCOLAR').toUpperCase(), pageWidth / 2, 9.5, {
      align: 'center',
    });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    const subParts = [
      school?.network || 'Educação Especial — Inclusão, AEE e DUA',
      school?.codeCie ? `CIE: ${school.codeCie}` : '',
      school?.city || '',
    ].filter(Boolean);
    doc.text(subParts.join(' • '), pageWidth / 2, 15.2, { align: 'center' });

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.8);
    doc.text(
      `PLANO DE ATENDIMENTO EDUCACIONAL ESPECIALIZADO (PAEE) — ANO LETIVO ${anoLetivo}`,
      pageWidth / 2,
      20.8,
      { align: 'center' }
    );
  };

  drawHeader();
  let y = 31;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageHeight - 18) {
      doc.addPage();
      drawHeader();
      y = 31;
    }
  };

  const drawSectionTitle = (title: string) => {
    ensureSpace(12);
    doc.setFillColor(238, 242, 255);
    doc.setDrawColor(199, 210, 254);
    doc.roundedRect(margin, y, maxWidth, 7, 1.5, 1.5, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(49, 46, 129);
    doc.text(title.toUpperCase(), margin + 3, y + 4.8);
    y += 10;
  };

  const drawTextBlock = (label: string, content: string) => {
    const cleanContent = content.trim() || 'Não registrado.';
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    const lines = doc.splitTextToSize(cleanContent, maxWidth - 4);
    ensureSpace(8 + lines.length * 4.2);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.2);
    doc.setTextColor(51, 65, 85);
    doc.text(label, margin, y);
    y += 4.2;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(30, 41, 59);
    doc.text(lines, margin + 2, y);
    y += lines.length * 4.2 + 3.5;
  };

  // Identificação do Estudante
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(margin, y, maxWidth, 24, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(15, 23, 42);
  doc.text(plano.studentName || student?.name || 'Estudante', margin + 4, y + 6.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.3);
  doc.setTextColor(51, 65, 85);
  doc.text(`Turma: ${plano.className || student?.className || '—'}`, margin + 4, y + 12.5);
  doc.text(`RA: ${plano.ra || student?.ra || '—'}`, margin + 62, y + 12.5);
  doc.text(
    `Situação do PAEE: ${PLANO_STATUS_LABEL[plano.status] || plano.status}`,
    margin + 120,
    y + 12.5
  );

  doc.text(
    `Especialista / AEE: ${plano.profissionalResponsavel || 'Equipe AEE / Gestão'}`,
    margin + 4,
    y + 18.5
  );
  doc.text(
    `Atualizado em: ${formatDateBr(String(plano.updatedAt || '').slice(0, 10))}`,
    margin + 120,
    y + 18.5
  );
  y += 29;

  // 1. Perfil Pedagógico e Apoios
  drawSectionTitle('1. Perfil Pedagógico, Apoios Ativos e Potencialidades');
  drawTextBlock(
    'Apoios Educacionais Ativos:',
    plano.apoiosAtivos.length > 0 ? plano.apoiosAtivos.join(' • ') : 'Sem apoios específicos marcados.'
  );
  drawTextBlock('Potencialidades e Interesses:', plano.potencialidades);

  // 2. Barreiras e Estratégias DUA
  drawSectionTitle('2. Barreiras de Aprendizagem e Estratégias DUA');
  drawTextBlock('Barreiras Identificadas (foco pedagógico):', plano.barreiras);
  drawTextBlock(
    'Estratégias DUA Recomendadas:',
    plano.estrategiasDua.length > 0
      ? plano.estrategiasDua.join(' • ')
      : 'Estratégias universais de acessibilidade pedagógica.'
  );
  drawTextBlock('Adaptações Didáticas e Avaliativas:', plano.estrategiasAvaliacao);

  // 3. Metas Bimestrais
  drawSectionTitle('3. Metas Pedagógicas Bimestrais');
  const metas = plano.metasBimestrais || [];
  if (metas.length === 0) {
    drawTextBlock('Metas:', 'Nenhuma meta bimestral cadastrada até o momento.');
  } else {
    metas.forEach(meta => {
      const text = meta.objetivo?.trim() || 'Meta ainda não preenchida.';
      const statusLabel = META_STATUS_LABEL[meta.status] || meta.status;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.4);
      const lines = doc.splitTextToSize(text, maxWidth - 36);
      const rowH = Math.max(8, lines.length * 4.1 + 3.5);
      ensureSpace(rowH + 2);

      doc.setDrawColor(226, 232, 240);
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(margin, y, maxWidth, rowH, 1.2, 1.2, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(67, 56, 202);
      doc.text(BIMESTRE_LABEL[meta.bimestre] || meta.bimestre, margin + 2.5, y + 4.8);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.4);
      doc.setTextColor(100, 116, 139);
      doc.text(statusLabel, margin + 2.5, y + 8.6);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.3);
      doc.setTextColor(30, 41, 59);
      doc.text(lines, margin + 33, y + 4.8);

      y += rowH + 2;
    });
    y += 2;
  }

  // 4. Cronograma Semanal AEE / Contraturno
  drawSectionTitle('4. Cronograma Semanal AEE / Apoio Escolar');
  const cronograma = plano.cronogramaAee || [];
  if (cronograma.length === 0) {
    drawTextBlock('Cronograma:', 'Sem horários semanais cadastrados.');
  } else {
    cronograma.forEach(slot => {
      ensureSpace(8);
      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(margin, y, maxWidth, 7.2, 1.2, 1.2, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.2);
      doc.setTextColor(15, 23, 42);
      doc.text(`${slot.diaSemana || '—'} · ${slot.horario || '—'}`, margin + 3, y + 4.8);

      doc.setFont('helvetica', 'normal');
      doc.setTextColor(71, 85, 105);
      doc.text(`${slot.tipo} — ${slot.local || 'Sala de Recursos'}`, margin + 62, y + 4.8);
      y += 8.6;
    });
    y += 3;
  }

  // Aviso LGPD/ECA + Bloco de 4 Assinaturas
  ensureSpace(48);
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(margin, y, maxWidth, 10.5, 1.5, 1.5, 'FD');
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  const lgpdLines = doc.splitTextToSize(
    'Conformidade LGPD (Lei nº 13.709/2018) e ECA: documento de caráter estritamente pedagógico voltado à eliminação de barreiras de aprendizagem e organização de apoios DUA/AEE. Não contém nem substitui laudo clínico.',
    maxWidth - 6
  );
  doc.text(lgpdLines, margin + 3, y + 4.3);
  y += 16;

  // 2x2 Grid de Assinaturas (Professor AEE, Coordenação/PAAC, Direção, Responsável)
  const colW = (maxWidth - 12) / 2;
  const sigLabels = [
    'Professor(a) AEE / Especialista',
    'Coordenação Pedagógica / PAAC',
    'Direção Escolar',
    'Responsável Legal pelo Estudante',
  ];

  for (let row = 0; row < 2; row++) {
    ensureSpace(18);
    const lineY = y + 9;
    for (let col = 0; col < 2; col++) {
      const idx = row * 2 + col;
      const xStart = margin + col * (colW + 12);
      doc.setDrawColor(100, 116, 139);
      doc.line(xStart, lineY, xStart + colW, lineY);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(51, 65, 85);
      doc.text(sigLabels[idx], xStart + colW / 2, lineY + 4.2, { align: 'center' });
    }
    y += 18;
  }

  // Rodapé paginado
  const totalPages = doc.getNumberOfPages();
  const emittedAt = new Date().toLocaleString('pt-BR');
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.4);
    doc.setTextColor(148, 163, 184);
    doc.text(
      `Plano PAEE Oficial — Emitido em ${emittedAt} · Uso pedagógico restrito (LGPD/ECA)`,
      margin,
      pageHeight - 8
    );
    doc.text(`Página ${p} de ${totalPages}`, pageWidth - margin, pageHeight - 8, {
      align: 'right',
    });
  }

  doc.save(
    `plano_paee_${anoLetivo}_${sanitizeSlug(plano.studentName || student?.name || 'estudante')}.pdf`
  );
}

/**
 * 2. Guia DUA da Turma (PDF)
 * Resumo limpo por turma listando APENAS estratégias pedagógicas e avaliativas
 * para orientar professores e substitutos — sem qualquer nota sigilosa ou dado clínico.
 */
export function exportGuiaDuaTurmaPdf(params: {
  school?: School | null;
  className: string;
  students: Student[];
  planos: EducacaoEspecialPlano[];
  anoLetivo: number;
}): void {
  const { school, className, students, planos, anoLetivo } = params;

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 15;
  const maxWidth = pageWidth - margin * 2;

  const planoByStudentId = new Map<string, EducacaoEspecialPlano>();
  planos.forEach(p => planoByStudentId.set(p.studentId, p));

  const drawHeader = () => {
    doc.setFillColor(91, 33, 182); // violet-800
    doc.rect(0, 0, pageWidth, 24, 'F');

    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text((school?.name || 'UNIDADE ESCOLAR').toUpperCase(), pageWidth / 2, 9.5, {
      align: 'center',
    });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.text(
      `Orientação Prática para Docentes e Substitutos • Ano Letivo ${anoLetivo}`,
      pageWidth / 2,
      15.2,
      { align: 'center' }
    );

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text(`GUIA DUA DA TURMA — ${className.toUpperCase()}`, pageWidth / 2, 20.8, {
      align: 'center',
    });
  };

  drawHeader();
  let y = 31;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageHeight - 18) {
      doc.addPage();
      drawHeader();
      y = 31;
    }
  };

  // Resumo consolidado de estratégias DUA da turma
  const allClassStrategies = new Set<string>();
  const allClassSupports = new Set<string>();
  students.forEach(stu => {
    const plano = planoByStudentId.get(stu.id);
    if (plano) {
      (Array.isArray(plano.estrategiasDua) ? plano.estrategiasDua : []).forEach(s =>
        allClassStrategies.add(s)
      );
      (Array.isArray(plano.apoiosAtivos) ? plano.apoiosAtivos : []).forEach(a =>
        allClassSupports.add(a)
      );
    } else {
      const dua = getStudentDuaSummary(stu);
      dua.tags.forEach(t => allClassStrategies.add(t));
    }
  });

  doc.setFillColor(245, 243, 255);
  doc.setDrawColor(221, 214, 254);
  const stratSummaryText =
    allClassStrategies.size > 0
      ? Array.from(allClassStrategies).join(' • ')
      : 'Aplicar estratégias universais DUA (enunciados claros, apoio visual e tempo flexível).';
  const stratLines = doc.splitTextToSize(`Estratégias prioritárias na turma: ${stratSummaryText}`, maxWidth - 8);
  const boxH = 11 + stratLines.length * 4.2;
  doc.roundedRect(margin, y, maxWidth, boxH, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(76, 29, 149);
  doc.text(
    `Resumo da Turma ${className} — ${students.length} estudante(s) acompanhado(s)`,
    margin + 4,
    y + 6
  );

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(51, 65, 85);
  doc.text(stratLines, margin + 4, y + 11.2);
  y += boxH + 6;

  if (students.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    doc.text('Nenhum estudante sinalizado com DUA / PAEE nesta turma.', margin, y + 6);
  } else {
    students.forEach((stu, idx) => {
      const plano = planoByStudentId.get(stu.id);
      const dua = getStudentDuaSummary(stu);

      const apoios = plano?.apoiosAtivos?.length
        ? plano.apoiosAtivos.join(' • ')
        : 'Acompanhamento pedagógico em sala';
      const estrategias = plano?.estrategiasDua?.length
        ? plano.estrategiasDua.join(' • ')
        : dua.tags.length
        ? dua.tags.join(' • ')
        : 'Estratégias DUA universais';
      const avaliacao =
        plano?.estrategiasAvaliacao?.trim() ||
        dua.needsText ||
        'Oferecer enunciados objetivos, apoio visual e tempo flexível conforme necessidade.';

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.3);
      const estLines = doc.splitTextToSize(`Estratégias DUA: ${estrategias}`, maxWidth - 8);
      const avalLines = doc.splitTextToSize(`Adaptações didáticas/avaliativas: ${avaliacao}`, maxWidth - 8);
      const cardH = 15 + estLines.length * 4.1 + avalLines.length * 4.1 + 4;

      ensureSpace(cardH + 3);

      doc.setFillColor(255, 255, 255);
      doc.setDrawColor(203, 213, 225);
      doc.roundedRect(margin, y, maxWidth, cardH, 2, 2, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.2);
      doc.setTextColor(15, 23, 42);
      doc.text(`${idx + 1}. ${stu.name}`, margin + 4, y + 6);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.8);
      doc.setTextColor(109, 40, 217);
      doc.text(`Apoios: ${apoios}`, margin + 4, y + 10.8);

      let cy = y + 15.5;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.2);
      doc.setTextColor(30, 41, 59);
      doc.text(estLines, margin + 4, cy);
      cy += estLines.length * 4.1 + 2;

      doc.setTextColor(51, 65, 85);
      doc.text(avalLines, margin + 4, cy);

      y += cardH + 3.5;
    });
  }

  // Rodapé LGPD
  const totalPages = doc.getNumberOfPages();
  const emittedAt = new Date().toLocaleString('pt-BR');
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.4);
    doc.setTextColor(148, 163, 184);
    doc.text(
      `Guia DUA da Turma (${className}) — Emitido em ${emittedAt} · Uso docente exclusivo (LGPD/ECA — sem dados clínicos)`,
      margin,
      pageHeight - 8
    );
    doc.text(`Página ${p} de ${totalPages}`, pageWidth - margin, pageHeight - 8, {
      align: 'right',
    });
  }

  doc.save(`guia_dua_${anoLetivo}_${sanitizeSlug(className)}.pdf`);
}
