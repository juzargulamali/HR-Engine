import "server-only";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Document, Page, View, Text, Image, StyleSheet, Font } from "@react-pdf/renderer";
import { cellText, totalLabel, type Column, type ReportData } from "./model";
import type { FileHeader } from "./excel";

Font.registerHyphenationCallback((word) => [word]);
const FONT_DIR = path.join(process.cwd(), "src", "lib", "pdf", "fonts");
Font.register({ family: "Carlito", fonts: [{ src: path.join(FONT_DIR, "Carlito-Regular.ttf"), fontWeight: "normal" }, { src: path.join(FONT_DIR, "Carlito-Bold.ttf"), fontWeight: "bold" }] });

const styles = StyleSheet.create({
  page: { paddingTop: 28, paddingBottom: 40, paddingHorizontal: 24, fontFamily: "Carlito", fontSize: 8 },
  logo: { width: 110, marginBottom: 6 },
  title: { fontSize: 13, fontWeight: "bold" },
  meta: { marginTop: 2 },
  head: { flexDirection: "row", borderBottomWidth: 1, borderColor: "#1C5C6B", paddingBottom: 3, marginTop: 8, fontWeight: "bold" },
  row: { flexDirection: "row", borderBottomWidth: 0.5, borderColor: "#cccccc", paddingVertical: 2 },
  cell: { paddingRight: 3 },
  total: { flexDirection: "row", paddingVertical: 2, fontWeight: "bold" },
  footer: { position: "absolute", bottom: 18, left: 24, right: 24, flexDirection: "row", justifyContent: "space-between" },
});

const weight = (c: Column) => (c.type === "text" ? 1.6 : 1);

export function ReportDocument({ header, data }: { header: FileHeader; data: ReportData }) {
  const logo = `data:image/png;base64,${readFileSync(path.join(process.cwd(), "public", "brand", "enginious-logo.png")).toString("base64")}`;
  const numeric = (c: Column) => c.type === "money" || c.type === "number" || c.type === "days";
  const cell = (c: Column, text: string, key: string) => <Text key={key} style={[styles.cell, { flexGrow: weight(c), flexBasis: 0, textAlign: numeric(c) ? "right" : "left" }]}>{text}</Text>;
  return (
    <Document title={header.title}>
      <Page size="A4" orientation="landscape" style={styles.page}>
        {/* eslint-disable-next-line jsx-a11y/alt-text -- react-pdf Image has no alt */}
        <Image src={logo} style={styles.logo} />
        <Text style={styles.title}>{header.title}</Text>
        <Text style={styles.meta}>{header.company}</Text>
        <Text style={styles.meta}>Period: {header.period}. Generated: {header.generated}.</Text>
        <View style={styles.head} fixed>{data.columns.map((c) => cell(c, c.label, c.key))}</View>
        {data.rows.map((row, i) => <View key={i} style={styles.row} wrap={false}>{data.columns.map((c) => cell(c, cellText(c, row[c.key] as string | null, row.currency as string | null), c.key))}</View>)}
        {data.rows.length === 0 ? <Text style={styles.meta}>No records for this period and these filters.</Text> : null}
        {data.totals.map((t, i) => (
          <View key={`t${i}`} style={styles.total} wrap={false}>
            {data.columns.map((c, n) => cell(c, n === 0 ? `Total: ${totalLabel(t)}` : c.sum && t.values[c.key] !== null && t.values[c.key] !== undefined ? cellText(c, t.values[c.key]!, t.currency) : "", c.key))}
          </View>
        ))}
        <View style={styles.footer} fixed>
          <Text>{header.title}, {header.period}</Text>
          <Text render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
        </View>
      </Page>
    </Document>
  );
}
