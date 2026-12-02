import { useCallback, useMemo } from "react";
import { FlatList, ScrollView, Text, View, type ListRenderItemInfo } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { estimateColumnWidths, parseCsvPreviewDocument } from "./document";

// Past this the file is better read as source; the table says how many rows it hid.
const MAX_ROWS = 5000;
const ROW_HEIGHT = 28;
const CHAR_WIDTH = 7.8;
const CELL_PADDING_X = 10;
const MIN_COLUMN_CHARS = 4;
const MAX_COLUMN_CHARS = 48;
const WIDTH_SAMPLE_ROWS = 200;

interface CsvRow {
  index: number;
  cells: string[];
}

interface CsvColumn {
  id: string;
  index: number;
  width: number;
}

export function FileCsvPreview({ source, delimiter }: { source: string; delimiter: string }) {
  const { t } = useTranslation();
  const document = useMemo(
    () => parseCsvPreviewDocument({ source, delimiter, maxRows: MAX_ROWS }),
    [source, delimiter],
  );
  const columns = useMemo<CsvColumn[]>(
    () =>
      estimateColumnWidths({
        document,
        minChars: MIN_COLUMN_CHARS,
        maxChars: MAX_COLUMN_CHARS,
        sampleRows: WIDTH_SAMPLE_ROWS,
      }).map((chars, index) => ({
        id: `column-${index}`,
        index,
        width: Math.ceil(chars * CHAR_WIDTH) + CELL_PADDING_X * 2,
      })),
    [document],
  );
  const gutterWidth =
    Math.ceil(String(document.rows.length).length * CHAR_WIDTH) + CELL_PADDING_X * 2;
  const tableWidth = columns.reduce((sum, column) => sum + column.width, gutterWidth);
  const data = useMemo<CsvRow[]>(
    () => document.rows.map((cells, index) => ({ index, cells })),
    [document],
  );

  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<CsvRow>) => (
      <CsvTableRow
        label={String(item.index + 1)}
        cells={item.cells}
        columns={columns}
        gutterWidth={gutterWidth}
        striped={item.index % 2 === 1}
      />
    ),
    [columns, gutterWidth],
  );
  const shownRowCount = document.rows.length;
  const totalRowCount = shownRowCount + document.truncatedRowCount;
  const footer = useMemo(
    () =>
      totalRowCount > shownRowCount ? (
        <Text style={styles.truncated} testID="file-csv-preview-truncated">
          {t("panels.file.csvTruncated", { shown: shownRowCount, total: totalRowCount })}
        </Text>
      ) : null,
    [shownRowCount, totalRowCount, t],
  );
  const getItemLayout = useCallback(
    (_: ArrayLike<CsvRow> | null | undefined, index: number) => ({
      length: ROW_HEIGHT,
      offset: ROW_HEIGHT * index,
      index,
    }),
    [],
  );

  return (
    <View style={styles.container} testID="file-csv-preview">
      <ScrollView
        horizontal
        style={styles.horizontalScroll}
        contentContainerStyle={styles.horizontalContent}
        showsHorizontalScrollIndicator
      >
        <View style={[styles.table, { width: tableWidth }]}>
          <CsvTableRow
            header
            label=""
            cells={document.header}
            columns={columns}
            gutterWidth={gutterWidth}
            striped={false}
          />
          <FlatList
            style={styles.body}
            data={data}
            keyExtractor={rowKey}
            renderItem={renderItem}
            getItemLayout={getItemLayout}
            initialNumToRender={40}
            windowSize={11}
            showsVerticalScrollIndicator
            ListFooterComponent={footer}
          />
        </View>
      </ScrollView>
    </View>
  );
}

function rowKey(row: CsvRow): string {
  return String(row.index);
}

function CsvTableRow({
  header = false,
  label,
  cells,
  columns,
  gutterWidth,
  striped,
}: {
  header?: boolean;
  label: string;
  cells: string[];
  columns: CsvColumn[];
  gutterWidth: number;
  striped: boolean;
}) {
  return (
    <View style={[styles.row, header && styles.headerRow, striped && styles.stripedRow]}>
      <View style={[styles.cell, styles.gutterCell, { width: gutterWidth }]}>
        <Text style={styles.gutterText} numberOfLines={1}>
          {label}
        </Text>
      </View>
      {columns.map((column) => (
        <View key={column.id} style={[styles.cell, { width: column.width }]}>
          <Text selectable numberOfLines={1} style={header ? styles.headerText : styles.cellText}>
            {cells[column.index] ?? ""}
          </Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    minHeight: 0,
  },
  horizontalScroll: {
    flex: 1,
    minHeight: 0,
  },
  horizontalContent: {
    flexGrow: 1,
  },
  table: {
    flex: 1,
    minHeight: 0,
  },
  body: {
    flex: 1,
    minHeight: 0,
  },
  row: {
    height: ROW_HEIGHT,
    flexDirection: "row",
    alignItems: "stretch",
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
  },
  headerRow: {
    backgroundColor: theme.colors.surface2,
  },
  stripedRow: {
    backgroundColor: theme.colors.surface1,
  },
  cell: {
    justifyContent: "center",
    paddingHorizontal: CELL_PADDING_X,
    borderRightWidth: theme.borderWidth[1],
    borderRightColor: theme.colors.border,
  },
  gutterCell: {
    alignItems: "flex-end",
  },
  gutterText: {
    color: theme.colors.foregroundExtraMuted,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
  },
  headerText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  cellText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  truncated: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[3],
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
