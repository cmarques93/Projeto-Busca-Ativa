import { jsPDF } from 'jspdf';
import * as XLSX from 'xlsx';
import {
  AnnualTimetableCriteria,
  SchoolCalendarConfig,
  SchoolCalendarEventType,
  SchoolClass,
  TeacherSubstitutionRecord,
  TimetableGridCell,
  TimetablePeriodDef,
  TimetableTeacherProfile
} from '../types';
import {
  TeacherTimetableRow,
  WEEKDAYS,
  getCellColorHex,
  getCellKey
} from './timetableEngine';
import { WEEKDAY_NAMES_PT } from './calendarUtils';
import { registrarAuditoria } from '../lib/auditService';

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeFilename(name: string): string {
  return String(name || 'horario')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
}

/**
 * Imprime um documento HTML limpo usando iframe oculto (sem window.open / popup, compatível com iframes).
 */
export function printHtmlDocument(htmlContent: string): void {
  const existing = document.getElementById('sigaescola-print-iframe');
  if (existing && existing.parentNode) {
    existing.parentNode.removeChild(existing);
  }

  const iframe = document.createElement('iframe');
  iframe.id = 'sigaescola-print-iframe';
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.visibility = 'hidden';
  document.body.appendChild(iframe);

  const doc = iframe.contentDocument || iframe.contentWindow?.document;
  if (!doc) return;

  doc.open();
  doc.write(htmlContent);
  doc.close();

  const triggerPrint = () => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      setTimeout(() => {
        if (iframe.parentNode) {
          iframe.parentNode.removeChild(iframe);
        }
      }, 2500);
    }
  };

  setTimeout(triggerPrint, 250);
}

function drawTimetablePdf(options: {
  title: string;
  subtitle: string;
  metaRight: string;
  periods: TimetablePeriodDef[];
  getCellLines: (dayOfWeek: number, period: TimetablePeriodDef) => {
    lines: string[];
    fillRgb: [number, number, number];
    textRgb: [number, number, number];
    isBold?: boolean;
  };
  footerNote?: string;
  filename: string;
}): void {
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a4',
  });

  const pageW = doc.internal.pageSize.getWidth(); // 297mm
  const pageH = doc.internal.pageSize.getHeight(); // 210mm
  const marginX = 12;
  const topY = 12;

  // Cabeçalho visual
  doc.setFillColor(15, 23, 42); // slate-900
  doc.roundedRect(marginX, topY, pageW - marginX * 2, 18, 2.5, 2.5, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text(options.title, marginX + 5, topY + 7.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(203, 213, 225);
  doc.text(options.subtitle, marginX + 5, topY + 13.5);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(226, 232, 240);
  doc.text(options.metaRight, pageW - marginX - 5, topY + 10.5, { align: 'right' });

  // Tabela da Grade Semanal
  const tableStartY = topY + 23;
  const tableW = pageW - marginX * 2;
  const firstColW = 34;
  const dayColW = (tableW - firstColW) / 5;

  const headerH = 8.5;
  const availableH = pageH - tableStartY - 14;
  const periodsCount = Math.max(1, options.periods.length);
  const rowH = Math.min(16, Math.max(10, (availableH - headerH) / periodsCount));

  // Cabeçalho da Tabela
  doc.setFillColor(241, 245, 249);
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.25);
  doc.rect(marginX, tableStartY, firstColW, headerH, 'FD');
  doc.setTextColor(30, 41, 59);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('AULA / HORÁRIO', marginX + firstColW / 2, tableStartY + 5.5, { align: 'center' });

  WEEKDAYS.forEach((wd, idx) => {
    const x = marginX + firstColW + idx * dayColW;
    doc.setFillColor(241, 245, 249);
    doc.rect(x, tableStartY, dayColW, headerH, 'FD');
    doc.setTextColor(30, 41, 59);
    doc.text(wd.label.toUpperCase(), x + dayColW / 2, tableStartY + 5.5, { align: 'center' });
  });

  // Linhas
  let currY = tableStartY + headerH;
  options.periods.forEach(p => {
    const isBreak = Boolean(p.isBreak || p.number <= 0);
    const actualH = isBreak ? Math.min(rowH, 8.5) : rowH;

    // Coluna da Aula
    doc.setFillColor(isBreak ? 241 : 248, isBreak ? 245 : 250, isBreak ? 249 : 252);
    doc.setDrawColor(203, 213, 225);
    doc.rect(marginX, currY, firstColW, actualH, 'FD');
    doc.setTextColor(30, 41, 59);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text(isBreak ? 'Intervalo' : p.label, marginX + 2.5, currY + (isBreak ? 4.4 : actualH / 2 - 0.8));

    if (p.start || p.end) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(isBreak ? 6.2 : 6.8);
      doc.setTextColor(100, 116, 139);
      doc.text(
        `${p.start || ''} - ${p.end || ''}`,
        marginX + 2.5,
        isBreak ? currY + 7.5 : currY + actualH / 2 + 3
      );
    }

    if (isBreak) {
      doc.setFillColor(241, 245, 249);
      doc.rect(marginX + firstColW, currY, dayColW * 5, actualH, 'FD');
      doc.setTextColor(100, 116, 139);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.text(
        `${p.label.toUpperCase()}${p.start && p.end ? ` (${p.start} - ${p.end})` : ''}`,
        marginX + firstColW + (dayColW * 5) / 2,
        currY + 5.2,
        { align: 'center' }
      );
    } else {
      WEEKDAYS.forEach((wd, idx) => {
        const x = marginX + firstColW + idx * dayColW;
        const cellInfo = options.getCellLines(wd.id, p);
        doc.setFillColor(cellInfo.fillRgb[0], cellInfo.fillRgb[1], cellInfo.fillRgb[2]);
        doc.setDrawColor(203, 213, 225);
        doc.rect(x, currY, dayColW, actualH, 'FD');

        doc.setTextColor(cellInfo.textRgb[0], cellInfo.textRgb[1], cellInfo.textRgb[2]);
        const lines = cellInfo.lines.filter(Boolean).slice(0, 3);
        const startTextY =
          lines.length === 1
            ? currY + actualH / 2 + 1.2
            : lines.length === 2
            ? currY + actualH / 2 - 1.2
            : currY + actualH / 2 - 2.8;

        lines.forEach((line, lineIdx) => {
          doc.setFont('helvetica', lineIdx === 0 && cellInfo.isBold !== false ? 'bold' : 'normal');
          doc.setFontSize(lineIdx === 0 ? 7.8 : 6.6);
          const clipped = doc.splitTextToSize(line, dayColW - 3)[0] || line;
          doc.text(clipped, x + dayColW / 2, startTextY + lineIdx * 3.4, { align: 'center' });
        });
      });
    }

    currY += actualH;
  });

  // Rodapé
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(100, 116, 139);
  const generatedStr = `Gerado em ${new Date().toLocaleDateString('pt-BR')} às ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
  doc.text(options.footerNote || 'Grade Horária Oficial da Unidade Escolar', marginX, pageH - 6);
  doc.text(generatedStr, pageW - marginX, pageH - 6, { align: 'right' });

  const finalPdfName = `${sanitizeFilename(options.filename)}.pdf`;
  void registrarAuditoria(
    'EXPORTOU_PDF',
    'grade_horaria',
    sanitizeFilename(options.filename),
    `Exportação em PDF da Grade Horária (${options.title || finalPdfName}).`
  );
  doc.save(finalPdfName);
}

function hexToRgb(hex: string | undefined, fallback: [number, number, number]): [number, number, number] {
  if (!hex) return fallback;
  const clean = hex.replace('#', '').trim();
  if (clean.length !== 6) return fallback;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return fallback;
  return [r, g, b];
}

// ============================================================================
// 1. HORÁRIO INDIVIDUAL POR PROFESSOR (PDF + IMPRESSÃO)
// ============================================================================

function extractTeacherMeta(teacher: TeacherTimetableRow, periods: TimetablePeriodDef[]) {
  const classSet = new Set<string>();
  let freeCount = 0;
  WEEKDAYS.forEach(w => {
    const daySlots = teacher.slotsByDay?.[w.id] || {};
    periods.forEach(p => {
      if (p.isBreak || p.number <= 0) return;
      const slot = daySlots[p.id];
      if (!slot || slot.status === 'livre') {
        freeCount += 1;
      } else if (slot.status === 'em_aula') {
        (slot.lessons || []).forEach(l => {
          if (l.className) classSet.add(l.className);
        });
      }
    });
  });
  return {
    classesTaught: Array.from(classSet).sort((a, b) => a.localeCompare(b, 'pt-BR', { numeric: true })),
    freeSlotsCount: freeCount,
  };
}

export function exportTeacherTimetablePdf(
  teacher: TeacherTimetableRow,
  periods: TimetablePeriodDef[],
  schoolName: string,
  year: number
): void {
  const teachingPeriods = periods.filter(p => !p.isBreak && p.number > 0);
  const displayPeriods = periods.length > 0 ? periods : teachingPeriods;
  const meta = extractTeacherMeta(teacher, displayPeriods);

  drawTimetablePdf({
    title: `HORÁRIO INDIVIDUAL — PROF. ${teacher.teacherName.toUpperCase()}`,
    subtitle: `${schoolName} • Ano Letivo ${year} • Áreas: ${teacher.areas.join(', ') || 'Geral'}`,
    metaRight: `${teacher.weeklyLessonsCount} aulas/sem • Limite diário: ${teacher.dailyLimit}`,
    periods: displayPeriods,
    filename: `Horario_Professor_${teacher.teacherName}_${year}`,
    footerNote: `Disciplinas: ${teacher.disciplines.join(', ') || 'Conforme atribuição'} • Turmas: ${meta.classesTaught.join(', ') || '—'}`,
    getCellLines: (dayOfWeek, period) => {
      const slot = teacher.slotsByDay?.[dayOfWeek]?.[period.id];
      if (!slot) {
        return {
          lines: ['—'],
          fillRgb: [255, 255, 255],
          textRgb: [148, 163, 184],
          isBold: false,
        };
      }
      if (slot.status === 'em_aula' && slot.lessons.length > 0) {
        const first = slot.lessons[0];
        return {
          lines: [
            slot.lessons.map(l => l.className).join(' / '),
            first.discipline || 'Aula',
            slot.lessons.some(l => l.hasPlatform) ? 'Usa Equipamento' : '',
          ],
          fillRgb: [238, 242, 255],
          textRgb: [30, 27, 75],
          isBold: true,
        };
      }
      if (slot.status === 'bloqueado') {
        const reason = (slot.blockReason || 'BLOQUEIO').toUpperCase();
        const isMulti = reason.includes('MULTI');
        return {
          lines: [slot.blockReason || 'ATPCA / MULTIPLICA'],
          fillRgb: isMulti ? [255, 228, 230] : [254, 243, 199],
          textRgb: isMulti ? [159, 18, 57] : [146, 64, 14],
          isBold: true,
        };
      }
      return {
        lines: ['Momento de Estudo - (HE)'],
        fillRgb: [236, 253, 245],
        textRgb: [6, 95, 70],
        isBold: false,
      };
    },
  });
}

export function printTeacherTimetable(
  teacher: TeacherTimetableRow,
  periods: TimetablePeriodDef[],
  schoolName: string,
  year: number
): void {
  const meta = extractTeacherMeta(teacher, periods);
  const rowsHtml = periods
    .map(p => {
      if (p.isBreak || p.number <= 0) {
        return `<tr class="break-row">
          <td class="period-col"><strong>Intervalo</strong><div class="time">${escapeHtml(p.start)} - ${escapeHtml(p.end)}</div></td>
          <td colspan="5" class="break-cell">${escapeHtml(p.label)}</td>
        </tr>`;
      }
      const cols = WEEKDAYS.map(w => {
        const slot = teacher.slotsByDay?.[w.id]?.[p.id];
        if (!slot) return `<td class="empty">—</td>`;
        if (slot.status === 'em_aula' && slot.lessons.length > 0) {
          const first = slot.lessons[0];
          return `<td class="lesson">
            <div class="main">${escapeHtml(slot.lessons.map(l => l.className).join(' / '))}</div>
            <div class="sub">${escapeHtml(first.discipline || 'Aula')}</div>
            ${slot.lessons.some(l => l.hasPlatform) ? '<div class="tag">Equipamento</div>' : ''}
          </td>`;
        }
        if (slot.status === 'bloqueado') {
          const reason = (slot.blockReason || 'ATPCA / MULTIPLICA').toUpperCase();
          const clsName = reason.includes('MULTI') ? 'multiplica' : 'atpca';
          return `<td class="${clsName}"><strong>${escapeHtml(slot.blockReason || 'ATPCA / MULTIPLICA')}</strong></td>`;
        }
        return `<td class="me">Momento de Estudo - (HE)</td>`;
      }).join('');

      return `<tr>
        <td class="period-col"><strong>${escapeHtml(p.label)}</strong><div class="time">${escapeHtml(p.start)} - ${escapeHtml(p.end)}</div></td>
        ${cols}
      </tr>`;
    })
    .join('');

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<title>Horário Individual — ${escapeHtml(teacher.teacherName)}</title>
<style>
  @page { size: A4 landscape; margin: 10mm; }
  body { font-family: Arial, Helvetica, sans-serif; color: #0f172a; margin: 0; padding: 0; }
  .header { background: #0f172a; color: #ffffff; padding: 12px 16px; border-radius: 8px; display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .header h1 { margin: 0; font-size: 16px; }
  .header p { margin: 3px 0 0; font-size: 11px; color: #cbd5e1; }
  .meta { text-align: right; font-size: 11px; font-weight: bold; }
  table { width: 100%; border-collapse: collapse; font-size: 11px; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 5px; text-align: center; vertical-align: middle; }
  th { background: #f1f5f9; font-weight: bold; text-transform: uppercase; font-size: 10px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .period-col { text-align: left; width: 105px; background: #f8fafc; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .time { font-size: 9px; color: #64748b; }
  .break-row td { background: #f1f5f9; color: #64748b; font-weight: bold; text-transform: uppercase; font-size: 10px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .lesson { background: #eef2ff; color: #1e1b4b; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .lesson .main { font-weight: bold; font-size: 11px; }
  .lesson .sub { font-size: 10px; margin-top: 2px; }
  .lesson .tag { font-size: 8px; margin-top: 2px; font-weight: bold; color: #0f766e; }
  .atpca { background: #fef3c7; color: #92400e; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .multiplica { background: #ffe4e6; color: #9f1239; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .me { background: #ecfdf5; color: #065f46; font-style: italic; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .empty { color: #94a3b8; }
  .footer { margin-top: 10px; font-size: 10px; color: #475569; display: flex; justify-content: space-between; }
</style>
</head>
<body>
  <div class="header">
    <div>
      <h1>HORÁRIO INDIVIDUAL — PROF. ${escapeHtml(teacher.teacherName.toUpperCase())}</h1>
      <p>${escapeHtml(schoolName)} • Ano Letivo ${year} • Áreas: ${escapeHtml(teacher.areas.join(', ') || 'Geral')}</p>
    </div>
    <div class="meta">
      <div>${teacher.weeklyLessonsCount} aulas/semana</div>
      <div>${meta.freeSlotsCount} horários em Momento de Estudo - (HE)</div>
    </div>
  </div>
  <table>
    <thead>
      <tr>
        <th>Aula / Horário</th>
        ${WEEKDAYS.map(w => `<th>${escapeHtml(w.label)}</th>`).join('')}
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="footer">
    <span><strong>Turmas:</strong> ${escapeHtml(meta.classesTaught.join(', ') || '—')} • <strong>Disciplinas:</strong> ${escapeHtml(teacher.disciplines.join(', ') || '—')}</span>
    <span>Impresso em ${new Date().toLocaleDateString('pt-BR')}</span>
  </div>
</body>
</html>`;

  printHtmlDocument(html);
}

// ============================================================================
// 2. HORÁRIO INDIVIDUAL POR TURMA (PDF + IMPRESSÃO)
// ============================================================================

export function exportClassTimetablePdf(
  cls: SchoolClass,
  periods: TimetablePeriodDef[],
  cellMap: Map<string, TimetableGridCell>,
  teachers: TimetableTeacherProfile[],
  criteria: AnnualTimetableCriteria,
  schoolName: string,
  year: number
): void {
  let totalLessons = 0;
  WEEKDAYS.forEach(w => {
    periods.forEach(p => {
      if (p.isBreak || p.number <= 0) return;
      if (cellMap.has(getCellKey(w.id, p.id, cls.id))) totalLessons += 1;
    });
  });

  drawTimetablePdf({
    title: `HORÁRIO DA TURMA — ${cls.name.toUpperCase()}`,
    subtitle: `${schoolName} • Ano Letivo ${year}${cls.shift ? ` • Turno: ${cls.shift}` : ''}`,
    metaRight: `${totalLessons} aulas semanais alocadas`,
    periods,
    filename: `Horario_Turma_${cls.name}_${year}`,
    footerNote: `Horário Semanal Oficial • Turma ${cls.name}`,
    getCellLines: (dayOfWeek, period) => {
      const cell = cellMap.get(getCellKey(dayOfWeek, period.id, cls.id));
      if (!cell) {
        return {
          lines: ['—'],
          fillRgb: [255, 255, 255],
          textRgb: [148, 163, 184],
          isBold: false,
        };
      }
      const colors = getCellColorHex(cell, teachers, criteria);
      const fillRgb = hexToRgb(colors.bg, [241, 245, 249]);
      const textRgb = hexToRgb(colors.text, [15, 23, 42]);

      if (cell.fixedLabel) {
        return {
          lines: [cell.fixedLabel],
          fillRgb,
          textRgb,
          isBold: true,
        };
      }
      return {
        lines: [
          cell.discipline || 'Aula',
          cell.teacherName || 'Sem docente',
          cell.equipmentType ? `[${cell.equipmentType}]` : cell.hasPlatform ? '[Notebook]' : '',
        ],
        fillRgb,
        textRgb,
        isBold: true,
      };
    },
  });
}

export function printClassTimetable(
  cls: SchoolClass,
  periods: TimetablePeriodDef[],
  cellMap: Map<string, TimetableGridCell>,
  teachers: TimetableTeacherProfile[],
  criteria: AnnualTimetableCriteria,
  schoolName: string,
  year: number
): void {
  const rowsHtml = periods
    .map(p => {
      if (p.isBreak || p.number <= 0) {
        return `<tr class="break-row">
          <td class="period-col"><strong>Intervalo</strong><div class="time">${escapeHtml(p.start)} - ${escapeHtml(p.end)}</div></td>
          <td colspan="5">${escapeHtml(p.label)}</td>
        </tr>`;
      }
      const cols = WEEKDAYS.map(w => {
        const cell = cellMap.get(getCellKey(w.id, p.id, cls.id));
        if (!cell) return `<td class="empty">—</td>`;
        const colors = getCellColorHex(cell, teachers, criteria);
        const styleAttr = `background:${escapeHtml(colors.bg)};color:${escapeHtml(colors.text)};-webkit-print-color-adjust:exact;print-color-adjust:exact;`;
        if (cell.fixedLabel) {
          return `<td style="${styleAttr}"><strong>${escapeHtml(cell.fixedLabel)}</strong></td>`;
        }
        return `<td style="${styleAttr}">
          <div class="main">${escapeHtml(cell.discipline || 'Aula')}</div>
          <div class="sub">${escapeHtml(cell.teacherName || 'Sem docente')}</div>
          ${cell.equipmentType ? `<div class="tag">${escapeHtml(cell.equipmentType)}</div>` : cell.hasPlatform ? '<div class="tag">Notebook</div>' : ''}
        </td>`;
      }).join('');

      return `<tr>
        <td class="period-col"><strong>${escapeHtml(p.label)}</strong><div class="time">${escapeHtml(p.start)} - ${escapeHtml(p.end)}</div></td>
        ${cols}
      </tr>`;
    })
    .join('');

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<title>Horário da Turma — ${escapeHtml(cls.name)}</title>
<style>
  @page { size: A4 landscape; margin: 10mm; }
  body { font-family: Arial, Helvetica, sans-serif; color: #0f172a; margin: 0; padding: 0; }
  .header { background: #0f172a; color: #ffffff; padding: 12px 16px; border-radius: 8px; display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .header h1 { margin: 0; font-size: 16px; }
  .header p { margin: 3px 0 0; font-size: 11px; color: #cbd5e1; }
  table { width: 100%; border-collapse: collapse; font-size: 11px; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 5px; text-align: center; vertical-align: middle; }
  th { background: #f1f5f9; font-weight: bold; text-transform: uppercase; font-size: 10px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .period-col { text-align: left; width: 105px; background: #f8fafc; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .time { font-size: 9px; color: #64748b; }
  .break-row td { background: #f1f5f9; color: #64748b; font-weight: bold; text-transform: uppercase; font-size: 10px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .main { font-weight: bold; font-size: 11px; }
  .sub { font-size: 10px; margin-top: 2px; opacity: 0.92; }
  .tag { font-size: 8px; margin-top: 2px; font-weight: bold; opacity: 0.9; }
  .empty { color: #94a3b8; }
  .footer { margin-top: 10px; font-size: 10px; color: #475569; display: flex; justify-content: space-between; }
</style>
</head>
<body>
  <div class="header">
    <div>
      <h1>HORÁRIO DA TURMA — ${escapeHtml(cls.name.toUpperCase())}</h1>
      <p>${escapeHtml(schoolName)} • Ano Letivo ${year}${cls.shift ? ` • Turno: ${escapeHtml(cls.shift)}` : ''}</p>
    </div>
    <div style="font-size:11px;font-weight:bold;">Grade Oficial</div>
  </div>
  <table>
    <thead>
      <tr>
        <th>Aula / Horário</th>
        ${WEEKDAYS.map(w => `<th>${escapeHtml(w.label)}</th>`).join('')}
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="footer">
    <span><strong>Turma:</strong> ${escapeHtml(cls.name)}</span>
    <span>Impresso em ${new Date().toLocaleDateString('pt-BR')}</span>
  </div>
</body>
</html>`;

  printHtmlDocument(html);
}

// ============================================================================
// 3. CALENDÁRIO LETIVO (PDF + EXCEL)
// ============================================================================

const CALENDAR_TYPE_LABEL: Record<SchoolCalendarEventType, string> = {
  feriado: 'Feriado',
  recesso: 'Recesso Escolar',
  ferias: 'Férias Escolares',
  sabado_letivo: 'Sábado Letivo',
  reposicao: 'Reposição de Aula',
  conselho_classe: 'Conselho de Classe',
  reuniao_pedagogica: 'Reunião Pedagógica',
};

function fmtBrDate(iso?: string): string {
  if (!iso) return '—';
  const parts = iso.slice(0, 10).split('-');
  return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : iso;
}

export function exportSchoolCalendarPdf(
  calendar: SchoolCalendarConfig,
  schoolName: string
): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const marginX = 12;
  let currY = 12;

  // Cabeçalho
  doc.setFillColor(15, 23, 42);
  doc.roundedRect(marginX, currY, pageW - marginX * 2, 18, 2.5, 2.5, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text(`CALENDÁRIO ESCOLAR LETIVO — ${calendar.year}`, marginX + 5, currY + 7.5);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(203, 213, 225);
  doc.text(schoolName || 'Unidade Escolar', marginX + 5, currY + 13.5);
  doc.text(
    `${(calendar.events || []).length} evento(s)`,
    pageW - marginX - 5,
    currY + 10.5,
    { align: 'right' }
  );

  currY += 23;

  // Bimestres
  doc.setTextColor(30, 41, 59);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text('BIMESTRES LETIVOS', marginX, currY);
  currY += 4;

  const bimW = (pageW - marginX * 2 - 6) / 4;
  (calendar.bimesters || []).slice(0, 4).forEach((bim, idx) => {
    const x = marginX + idx * (bimW + 2);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(x, currY, bimW, 13, 1.5, 1.5, 'FD');
    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text(bim.name, x + 2.5, currY + 5);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(71, 85, 105);
    doc.text(`${fmtBrDate(bim.startDate)} a ${fmtBrDate(bim.endDate)}`, x + 2.5, currY + 10);
  });

  currY += 19;

  // Tabela de Eventos
  doc.setTextColor(30, 41, 59);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text('FERIADOS, RECESSOS, FÉRIAS E DIAS ESPECIAIS', marginX, currY);
  currY += 4;

  const cols = [
    { label: 'DATA / PERÍODO', w: 36 },
    { label: 'DESCRIÇÃO', w: 72 },
    { label: 'CLASSIFICAÇÃO', w: 36 },
    { label: 'IMPACTO / EQUIV.', w: pageW - marginX * 2 - 144 },
  ];

  const drawHeader = () => {
    let x = marginX;
    doc.setFillColor(241, 245, 249);
    doc.setDrawColor(203, 213, 225);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(30, 41, 59);
    cols.forEach(c => {
      doc.rect(x, currY, c.w, 7, 'FD');
      doc.text(c.label, x + 2, currY + 4.7);
      x += c.w;
    });
    currY += 7;
  };

  drawHeader();

  const events = [...(calendar.events || [])].sort((a, b) => a.date.localeCompare(b.date));
  if (events.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text('Nenhum evento cadastrado para este ano letivo.', marginX + 2, currY + 6);
  } else {
    events.forEach((ev, idx) => {
      if (currY > pageH - 18) {
        doc.addPage();
        currY = 14;
        drawHeader();
      }
      const counts =
        ev.type === 'sabado_letivo' || ev.type === 'reposicao' || ev.countsAsSchoolDay === true;
      const dateStr =
        ev.endDate && ev.endDate !== ev.date
          ? `${fmtBrDate(ev.date)} a ${fmtBrDate(ev.endDate)}`
          : fmtBrDate(ev.date);
      const eqLabel = ev.equivalentWeekday ? ` · Equiv. ${WEEKDAY_NAMES_PT[ev.equivalentWeekday]}` : '';
      const impact = `${counts ? 'Dia letivo' : 'Não letivo'}${eqLabel}`;
      const rowVals = [
        dateStr,
        ev.title || '',
        CALENDAR_TYPE_LABEL[ev.type] || ev.type,
        impact,
      ];

      let x = marginX;
      doc.setFillColor(idx % 2 === 0 ? 255 : 248, idx % 2 === 0 ? 255 : 250, idx % 2 === 0 ? 255 : 252);
      doc.setDrawColor(226, 232, 240);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(30, 41, 59);
      cols.forEach((c, cIdx) => {
        doc.rect(x, currY, c.w, 7, 'FD');
        const clipped = doc.splitTextToSize(rowVals[cIdx], c.w - 3)[0] || '';
        doc.text(clipped, x + 2, currY + 4.7);
        x += c.w;
      });
      currY += 7;
    });
  }

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(100, 116, 139);
  doc.text(
    `Gerado em ${new Date().toLocaleDateString('pt-BR')} às ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`,
    pageW - marginX,
    pageH - 7,
    { align: 'right' }
  );

  const fileBase = sanitizeFilename(`Calendario_Letivo_${calendar.year}`);
  void registrarAuditoria(
    'EXPORTOU_PDF',
    'grade_calendario',
    fileBase,
    `Exportação em PDF do Calendário Letivo ${calendar.year} (${events.length} eventos).`
  );
  doc.save(`${fileBase}.pdf`);
}

export function exportSchoolCalendarExcel(
  calendar: SchoolCalendarConfig,
  schoolName: string
): void {
  const wb = XLSX.utils.book_new();

  const bimestersRows = [
    ['Escola', schoolName || 'Unidade Escolar', 'Ano Letivo', calendar.year],
    [],
    ['Bimestre', 'Data Início', 'Data Término'],
    ...(calendar.bimesters || []).map(b => [b.name, fmtBrDate(b.startDate), fmtBrDate(b.endDate)]),
  ];
  const wsBim = XLSX.utils.aoa_to_sheet(bimestersRows);
  wsBim['!cols'] = [{ wch: 24 }, { wch: 22 }, { wch: 18 }, { wch: 14 }];
  XLSX.utils.book_append_sheet(wb, wsBim, 'Bimestres');

  const events = [...(calendar.events || [])].sort((a, b) => a.date.localeCompare(b.date));
  const eventRows = [
    ['Data Início', 'Data Término', 'Descrição', 'Classificação', 'Conta Dia Letivo', 'Horário Equivalente'],
    ...events.map(ev => {
      const counts =
        ev.type === 'sabado_letivo' || ev.type === 'reposicao' || ev.countsAsSchoolDay === true;
      return [
        fmtBrDate(ev.date),
        ev.endDate && ev.endDate !== ev.date ? fmtBrDate(ev.endDate) : '',
        ev.title || '',
        CALENDAR_TYPE_LABEL[ev.type] || ev.type,
        counts ? 'Sim' : 'Não',
        ev.equivalentWeekday ? WEEKDAY_NAMES_PT[ev.equivalentWeekday] || '' : '',
      ];
    }),
  ];
  const wsEv = XLSX.utils.aoa_to_sheet(eventRows);
  wsEv['!cols'] = [{ wch: 14 }, { wch: 14 }, { wch: 40 }, { wch: 22 }, { wch: 16 }, { wch: 20 }];
  XLSX.utils.book_append_sheet(wb, wsEv, 'Eventos');

  const fileBase = sanitizeFilename(`Calendario_Letivo_${calendar.year}`);
  void registrarAuditoria(
    'EXPORTOU_EXCEL',
    'grade_calendario',
    fileBase,
    `Exportação em Excel do Calendário Letivo ${calendar.year} (${events.length} eventos).`
  );
  XLSX.writeFile(wb, `${fileBase}.xlsx`);
}

// ============================================================================
// 4. ROTEIRO / ESCALA DE SUBSTITUIÇÕES (IMPRESSÃO ISOLADA + PDF + EXCEL)
// ============================================================================

export function printSubstitutionsSchedule(
  records: TeacherSubstitutionRecord[],
  scopeTitle: string,
  schoolName: string
): void {
  const rowsHtml =
    records.length === 0
      ? `<tr><td colspan="7" style="text-align:center;color:#64748b;padding:16px;">Nenhuma substituição registrada neste recorte.</td></tr>`
      : records
          .map(
            sub => `<tr>
              <td>${escapeHtml(fmtBrDate(sub.date))}</td>
              <td><strong>${escapeHtml(sub.periodLabel || `${sub.periodNumber}ª`)}</strong></td>
              <td><strong>${escapeHtml(sub.className)}</strong></td>
              <td>${escapeHtml(sub.absentTeacherName)}<div class="sub">${escapeHtml(sub.discipline)}</div></td>
              <td><strong>${escapeHtml(sub.substituteTeacherName)}</strong></td>
              <td>${escapeHtml(sub.activityInstructions || '—')}${sub.activityResources ? `<div class="sub">Recursos: ${escapeHtml(sub.activityResources)}</div>` : ''}</td>
              <td>${escapeHtml(sub.reason || '—')}</td>
            </tr>`
          )
          .join('');

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<title>Roteiro de Substituições — ${escapeHtml(scopeTitle)}</title>
<style>
  @page { size: A4 landscape; margin: 10mm; }
  body { font-family: Arial, Helvetica, sans-serif; color: #0f172a; margin: 0; }
  .header { background: #0f172a; color: #fff; padding: 12px 16px; border-radius: 8px; display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .header h1 { margin: 0; font-size: 15px; }
  .header p { margin: 3px 0 0; font-size: 11px; color: #cbd5e1; }
  table { width: 100%; border-collapse: collapse; font-size: 10.5px; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 7px; text-align: left; vertical-align: top; }
  th { background: #f1f5f9; font-size: 9.5px; text-transform: uppercase; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .sub { font-size: 9.5px; color: #475569; margin-top: 2px; }
  .footer { margin-top: 10px; font-size: 9.5px; color: #64748b; display: flex; justify-content: space-between; }
</style>
</head>
<body>
  <div class="header">
    <div>
      <h1>ROTEIRO E ESCALA DE SUBSTITUIÇÕES</h1>
      <p>${escapeHtml(schoolName)} • ${escapeHtml(scopeTitle)}</p>
    </div>
    <div style="font-size:11px;font-weight:bold;">${records.length} registro(s)</div>
  </div>
  <table>
    <thead>
      <tr>
        <th style="width:78px;">Data</th>
        <th style="width:72px;">Aula</th>
        <th style="width:74px;">Turma</th>
        <th style="width:150px;">Ausente / Disciplina</th>
        <th style="width:140px;">Substituto</th>
        <th>Roteiro de Atividade</th>
        <th style="width:120px;">Motivo</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="footer">
    <span>Escala Oficial de Substituições</span>
    <span>Impresso em ${new Date().toLocaleDateString('pt-BR')}</span>
  </div>
</body>
</html>`;

  void registrarAuditoria(
    'EXPORTOU_PDF',
    'grade_calendario',
    sanitizeFilename(`Impressao_Substituicoes_${scopeTitle}`),
    `Impressão limpa da Escala/Roteiro de Substituições (${scopeTitle} · ${records.length} registro(s)).`
  );
  printHtmlDocument(html);
}

export function exportSubstitutionsPdf(
  records: TeacherSubstitutionRecord[],
  scopeTitle: string,
  schoolName: string
): void {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const marginX = 12;
  let currY = 12;

  doc.setFillColor(15, 23, 42);
  doc.roundedRect(marginX, currY, pageW - marginX * 2, 16, 2.5, 2.5, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text('ROTEIRO E ESCALA DE SUBSTITUIÇÕES', marginX + 5, currY + 7);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(203, 213, 225);
  doc.text(`${schoolName || 'Unidade Escolar'} • ${scopeTitle}`, marginX + 5, currY + 12.5);
  doc.text(`${records.length} registro(s)`, pageW - marginX - 5, currY + 9.5, { align: 'right' });

  currY += 20;

  const cols = [
    { label: 'DATA', w: 22 },
    { label: 'AULA', w: 20 },
    { label: 'TURMA', w: 22 },
    { label: 'AUSENTE (DISCIPLINA)', w: 50 },
    { label: 'SUBSTITUTO', w: 42 },
    { label: 'ROTEIRO DE ATIVIDADE', w: 82 },
    { label: 'MOTIVO', w: pageW - marginX * 2 - 238 },
  ];

  const drawHeader = () => {
    let x = marginX;
    doc.setFillColor(241, 245, 249);
    doc.setDrawColor(203, 213, 225);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(30, 41, 59);
    cols.forEach(c => {
      doc.rect(x, currY, c.w, 7, 'FD');
      doc.text(c.label, x + 2, currY + 4.7);
      x += c.w;
    });
    currY += 7;
  };

  drawHeader();

  records.forEach((sub, idx) => {
    if (currY > pageH - 18) {
      doc.addPage();
      currY = 14;
      drawHeader();
    }
    const vals = [
      fmtBrDate(sub.date),
      sub.periodLabel || `${sub.periodNumber}ª`,
      sub.className || '—',
      `${sub.absentTeacherName} (${sub.discipline || ''})`,
      sub.substituteTeacherName || '—',
      sub.activityInstructions || '—',
      sub.reason || '—',
    ];
    let x = marginX;
    doc.setFillColor(idx % 2 === 0 ? 255 : 248, idx % 2 === 0 ? 255 : 250, idx % 2 === 0 ? 255 : 252);
    doc.setDrawColor(226, 232, 240);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(30, 41, 59);
    cols.forEach((c, cIdx) => {
      doc.rect(x, currY, c.w, 8, 'FD');
      const clipped = doc.splitTextToSize(vals[cIdx], c.w - 3)[0] || '';
      doc.text(clipped, x + 2, currY + 5);
      x += c.w;
    });
    currY += 8;
  });

  const fileBase = sanitizeFilename(`Substituicoes_${scopeTitle}`);
  void registrarAuditoria(
    'EXPORTOU_PDF',
    'grade_calendario',
    fileBase,
    `Exportação em PDF da Escala/Roteiro de Substituições (${scopeTitle} · ${records.length} registro(s)).`
  );
  doc.save(`${fileBase}.pdf`);
}

export function exportSubstitutionsExcel(
  records: TeacherSubstitutionRecord[],
  scopeTitle: string
): void {
  const wb = XLSX.utils.book_new();
  const rows = [
    ['Data', 'Aula', 'Turma', 'Professor Ausente', 'Disciplina', 'Substituto', 'Ciência', 'Roteiro de Atividade', 'Recursos', 'Motivo'],
    ...records.map(sub => [
      fmtBrDate(sub.date),
      sub.periodLabel || `${sub.periodNumber}ª`,
      sub.className || '',
      sub.absentTeacherName || '',
      sub.discipline || '',
      sub.substituteTeacherName || '',
      sub.acknowledgedBySubstituteAt ? 'Confirmada' : 'Pendente',
      sub.activityInstructions || '',
      sub.activityResources || '',
      sub.reason || '',
    ]),
  ];
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = [
    { wch: 12 },
    { wch: 10 },
    { wch: 12 },
    { wch: 24 },
    { wch: 20 },
    { wch: 24 },
    { wch: 12 },
    { wch: 42 },
    { wch: 24 },
    { wch: 22 },
  ];
  XLSX.utils.book_append_sheet(wb, ws, 'Substituicoes');

  const fileBase = sanitizeFilename(`Substituicoes_${scopeTitle}`);
  void registrarAuditoria(
    'EXPORTOU_EXCEL',
    'grade_calendario',
    fileBase,
    `Exportação em Excel da Escala/Roteiro de Substituições (${scopeTitle} · ${records.length} registro(s)).`
  );
  XLSX.writeFile(wb, `${fileBase}.xlsx`);
}

// ============================================================================
// 5. FLUXO FREQUÊNCIA DIÁRIA / AOE (IMPRESSÃO ISOLADA + PDF + EXCEL)
// ============================================================================

export interface AoeFlowRouteExportItem {
  dayLabel: string;
  transitionLabel: string;
  assignedAgent: string;
  triggerRoom: string;
  chainDescription: string;
  savedRooms: string[];
  isBottleneck: boolean;
}

export interface AoeFlowMovementExportItem {
  dayLabel: string;
  transitionLabel: string;
  teacherName: string;
  fromLocation: string;
  toLocation: string;
  movementType: string;
  needsAoeAtDestination: boolean;
}

export function printAoeFlowReport(
  routes: AoeFlowRouteExportItem[],
  movements: AoeFlowMovementExportItem[],
  schoolName: string,
  year: number,
  agentsCount: number
): void {
  const routesHtml =
    routes.length === 0
      ? `<tr><td colspan="5" style="text-align:center;color:#64748b;padding:12px;">Nenhuma sala necessita de apoio AOE no filtro selecionado.</td></tr>`
      : routes
          .map(
            r => `<tr class="${r.isBottleneck ? 'bottleneck' : ''}">
              <td>${escapeHtml(r.dayLabel)}</td>
              <td><strong>${escapeHtml(r.transitionLabel)}</strong></td>
              <td><strong>${escapeHtml(r.assignedAgent)}</strong></td>
              <td><strong>${escapeHtml(r.triggerRoom)}</strong></td>
              <td>${escapeHtml(r.chainDescription)}${r.savedRooms.length ? ` <em>(Libera: ${escapeHtml(r.savedRooms.join(', '))})</em>` : ''}</td>
            </tr>`
          )
          .join('');

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<title>Fluxo Frequência Diária (AOE) — ${year}</title>
<style>
  @page { size: A4 landscape; margin: 10mm; }
  body { font-family: Arial, Helvetica, sans-serif; color: #0f172a; margin: 0; }
  .header { background: #0f172a; color: #fff; padding: 12px 16px; border-radius: 8px; display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .header h1 { margin: 0; font-size: 15px; }
  .header p { margin: 3px 0 0; font-size: 11px; color: #cbd5e1; }
  table { width: 100%; border-collapse: collapse; font-size: 10.5px; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 7px; text-align: left; vertical-align: top; }
  th { background: #f1f5f9; font-size: 9.5px; text-transform: uppercase; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .bottleneck { background: #fff1f2; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .footer { margin-top: 10px; font-size: 9.5px; color: #64748b; display: flex; justify-content: space-between; }
</style>
</head>
<body>
  <div class="header">
    <div>
      <h1>FLUXO DE TROCAS &amp; APOIO FREQUÊNCIA DIÁRIA (AOE)</h1>
      <p>${escapeHtml(schoolName)} • Ano Letivo ${year} • ${agentsCount} agente(s) AOE disponível(is)</p>
    </div>
    <div style="font-size:11px;font-weight:bold;">${routes.length} deslocamento(s) AOE • ${movements.length} trocas</div>
  </div>
  <table>
    <thead>
      <tr>
        <th style="width:95px;">Dia</th>
        <th style="width:120px;">Troca de Aula</th>
        <th style="width:110px;">Agente AOE</th>
        <th style="width:95px;">Segurar Sala</th>
        <th>Fluxo Operacional</th>
      </tr>
    </thead>
    <tbody>${routesHtml}</tbody>
  </table>
  <div class="footer">
    <span>Guia Operacional de Trocas de Sala (AOE)</span>
    <span>Impresso em ${new Date().toLocaleDateString('pt-BR')}</span>
  </div>
</body>
</html>`;

  void registrarAuditoria(
    'EXPORTOU_PDF',
    'grade_calendario',
    sanitizeFilename(`Impressao_Fluxo_AOE_${year}`),
    `Impressão limpa do Fluxo Frequência Diária / AOE (${year} · ${routes.length} deslocamentos).`
  );
  printHtmlDocument(html);
}

export function exportAoeFlowPdf(
  routes: AoeFlowRouteExportItem[],
  schoolName: string,
  year: number,
  agentsCount: number
): void {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const marginX = 12;
  let currY = 12;

  doc.setFillColor(15, 23, 42);
  doc.roundedRect(marginX, currY, pageW - marginX * 2, 16, 2.5, 2.5, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text('FLUXO DE TROCAS & APOIO FREQUÊNCIA DIÁRIA (AOE)', marginX + 5, currY + 7);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(203, 213, 225);
  doc.text(
    `${schoolName || 'Unidade Escolar'} • Ano Letivo ${year} • ${agentsCount} agente(s) AOE`,
    marginX + 5,
    currY + 12.5
  );
  doc.text(`${routes.length} deslocamento(s)`, pageW - marginX - 5, currY + 9.5, { align: 'right' });

  currY += 20;

  const cols = [
    { label: 'DIA', w: 28 },
    { label: 'TROCA DE AULA', w: 38 },
    { label: 'AGENTE AOE', w: 36 },
    { label: 'SEGURAR SALA', w: 32 },
    { label: 'FLUXO / CADEIA OPERACIONAL', w: pageW - marginX * 2 - 134 },
  ];

  const drawHeader = () => {
    let x = marginX;
    doc.setFillColor(241, 245, 249);
    doc.setDrawColor(203, 213, 225);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(30, 41, 59);
    cols.forEach(c => {
      doc.rect(x, currY, c.w, 7, 'FD');
      doc.text(c.label, x + 2, currY + 4.7);
      x += c.w;
    });
    currY += 7;
  };

  drawHeader();

  routes.forEach((r, idx) => {
    if (currY > pageH - 18) {
      doc.addPage();
      currY = 14;
      drawHeader();
    }
    const vals = [
      r.dayLabel,
      r.transitionLabel,
      r.assignedAgent,
      r.triggerRoom,
      `${r.chainDescription}${r.savedRooms.length ? ` (Libera: ${r.savedRooms.join(', ')})` : ''}`,
    ];
    let x = marginX;
    if (r.isBottleneck) {
      doc.setFillColor(255, 241, 242);
    } else {
      doc.setFillColor(idx % 2 === 0 ? 255 : 248, idx % 2 === 0 ? 255 : 250, idx % 2 === 0 ? 255 : 252);
    }
    doc.setDrawColor(226, 232, 240);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.3);
    doc.setTextColor(30, 41, 59);
    cols.forEach((c, cIdx) => {
      doc.rect(x, currY, c.w, 8, 'FD');
      const clipped = doc.splitTextToSize(vals[cIdx], c.w - 3)[0] || '';
      doc.text(clipped, x + 2, currY + 5);
      x += c.w;
    });
    currY += 8;
  });

  const fileBase = sanitizeFilename(`Fluxo_Frequencia_Diaria_AOE_${year}`);
  void registrarAuditoria(
    'EXPORTOU_PDF',
    'grade_calendario',
    fileBase,
    `Exportação em PDF do Fluxo Frequência Diária / AOE (${year} · ${routes.length} deslocamentos).`
  );
  doc.save(`${fileBase}.pdf`);
}

export function exportAoeFlowExcel(
  routes: AoeFlowRouteExportItem[],
  movements: AoeFlowMovementExportItem[],
  year: number
): void {
  const wb = XLSX.utils.book_new();

  const routeRows = [
    ['Dia', 'Troca de Aula', 'Agente AOE', 'Segurar Sala', 'Gargalo', 'Fluxo Operacional', 'Salas Liberadas'],
    ...routes.map(r => [
      r.dayLabel,
      r.transitionLabel,
      r.assignedAgent,
      r.triggerRoom,
      r.isBottleneck ? 'Sim' : 'Não',
      r.chainDescription,
      r.savedRooms.join(', '),
    ]),
  ];
  const wsRoutes = XLSX.utils.aoa_to_sheet(routeRows);
  wsRoutes['!cols'] = [{ wch: 14 }, { wch: 20 }, { wch: 18 }, { wch: 14 }, { wch: 10 }, { wch: 48 }, { wch: 24 }];
  XLSX.utils.book_append_sheet(wb, wsRoutes, 'Guia_AOE');

  const movRows = [
    ['Dia', 'Troca', 'Professor', 'Origem', 'Destino', 'Tipo de Fluxo', 'Requer AOE'],
    ...movements.map(m => [
      m.dayLabel,
      m.transitionLabel,
      m.teacherName,
      m.fromLocation,
      m.toLocation,
      m.movementType,
      m.needsAoeAtDestination ? 'Sim' : 'Não',
    ]),
  ];
  const wsMov = XLSX.utils.aoa_to_sheet(movRows);
  wsMov['!cols'] = [{ wch: 14 }, { wch: 18 }, { wch: 24 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 12 }];
  XLSX.utils.book_append_sheet(wb, wsMov, 'Fluxo_Trocas');

  const fileBase = sanitizeFilename(`Fluxo_Frequencia_Diaria_AOE_${year}`);
  void registrarAuditoria(
    'EXPORTOU_EXCEL',
    'grade_calendario',
    fileBase,
    `Exportação em Excel do Fluxo Frequência Diária / AOE (${year} · ${routes.length} deslocamentos).`
  );
  XLSX.writeFile(wb, `${fileBase}.xlsx`);
}
