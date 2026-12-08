import * as XLSX from "xlsx";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";

export interface ExcelReportOptions {
  filename: string;
  sheetName?: string;
  headers: string[];
  rows: (string | number | null | undefined)[][];
}

export interface PdfReportOptions {
  filename: string;
  title: string;
  subtitle?: string;
  metaLines?: string[];
  headers: string[];
  rows: (string | number | null | undefined)[][];
}

/**
 * Generates and directly downloads a real Microsoft Excel (.xlsx) workbook
 * with auto-fitted column widths and complete data rows.
 */
export function downloadReportExcel({
  filename,
  sheetName = "Report",
  headers,
  rows
}: ExcelReportOptions): void {
  const safeSheetName = sheetName.replace(/[\\/*?:[\]]/g, "_").slice(0, 31) || "Report";
  const normalizedRows = rows.map((r) =>
    r.map((cell) => (cell === null || cell === undefined || cell === "" ? "-" : cell))
  );

  const aoa: (string | number)[][] = [headers, ...normalizedRows];
  const worksheet = XLSX.utils.aoa_to_sheet(aoa);

  // Auto-fit column widths based on header & cell lengths
  worksheet["!cols"] = headers.map((h, colIdx) => {
    let maxLen = String(h || "").length;
    for (const row of normalizedRows) {
      const valLen = String(row[colIdx] ?? "").length;
      if (valLen > maxLen) maxLen = valLen;
    }
    return { wch: Math.min(Math.max(maxLen + 3, 12), 45) };
  });

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, safeSheetName);

  const finalFilename = filename.endsWith(".xlsx") ? filename : `${filename.replace(/\.csv$/i, "")}.xlsx`;
  XLSX.writeFile(workbook, finalFilename);
}

/**
 * Generates and directly downloads a styled SANASA General Insurance PDF report (.pdf)
 * with branded navy header, filter metadata, auto-wrapped table, and page numbers.
 */
export function downloadReportPDF({
  filename,
  title,
  subtitle = "Sanasa General Insurance Company Limited",
  metaLines = [],
  headers,
  rows
}: PdfReportOptions): void {
  const isWide = headers.length >= 7;
  const doc = new jsPDF({
    orientation: isWide ? "landscape" : "portrait",
    unit: "pt",
    format: "a4"
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();

  // Branded Navy Header Banner
  doc.setFillColor(16, 42, 67); // #102A43
  doc.rect(0, 0, pageWidth, 68, "F");

  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.text(title, 36, 30);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9.5);
  doc.setTextColor(191, 219, 254);
  doc.text(subtitle, 36, 48);

  const generatedLabel = `Generated: ${new Date().toLocaleString("en-GB")}`;
  doc.text(generatedLabel, pageWidth - 36, 48, { align: "right" });

  // Metadata Summary Strip
  let startY = 86;
  if (metaLines.length > 0) {
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    const boxHeight = 16 + metaLines.length * 14;
    doc.roundedRect(36, 76, pageWidth - 72, boxHeight, 6, 6, "FD");

    doc.setTextColor(51, 65, 85);
    doc.setFontSize(9);
    metaLines.forEach((line, idx) => {
      doc.text(line, 48, 92 + idx * 14);
    });
    startY = 76 + boxHeight + 14;
  }

  const normalizedRows =
    rows.length > 0
      ? rows.map((r) => r.map((cell) => (cell === null || cell === undefined || cell === "" ? "-" : String(cell))))
      : [headers.map((_, idx) => (idx === 0 ? "No matching records found" : "-"))];

  autoTable(doc, {
    startY,
    head: [headers],
    body: normalizedRows,
    margin: { left: 36, right: 36, bottom: 40 },
    theme: "grid",
    styles: {
      fontSize: isWide ? 7.5 : 8.5,
      cellPadding: 5,
      textColor: [30, 41, 59],
      lineColor: [226, 232, 240],
      lineWidth: 0.5,
      overflow: "linebreak"
    },
    headStyles: {
      fillColor: [16, 42, 67],
      textColor: [255, 255, 255],
      fontStyle: "bold",
      halign: "left"
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252]
    },
    didDrawPage: (data) => {
      const pageCount = doc.getNumberOfPages();
      doc.setFontSize(8);
      doc.setTextColor(148, 163, 184);
      doc.text(
        `Sanasa General Insurance PLC — Official System Audit Report`,
        36,
        pageHeight - 18
      );
      doc.text(
        `Page ${data.pageNumber} of ${pageCount}`,
        pageWidth - 36,
        pageHeight - 18,
        { align: "right" }
      );
    }
  });

  const finalFilename = filename.endsWith(".pdf") ? filename : `${filename}.pdf`;
  doc.save(finalFilename);
}

