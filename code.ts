type CalendarRow = {
  date: number;
  sun_short_title: string;
  sun_time: string;
  sun_url: string;
  moon_short_title: string;
  moon_time: string;
  moon_url: string;
};

type ImportMessage = {
  type: 'import-calendar';
  rows: CalendarRow[];
  warnings: string[];
};

type CancelMessage = {
  type: 'cancel';
};

type PluginMessage = ImportMessage | CancelMessage;

type ImportResult = {
  type: 'import-result';
  selectedDays: number;
  matchedDays: number;
  updatedTitles: number;
  updatedTimes: number;
  updatedLinks: number;
  errors: string[];
};

figma.showUI(__html__, {
  width: 440,
  height: 520,
  themeColors: true,
});

function findTextNode(root: ComponentNode | InstanceNode, name: string): TextNode | null {
  const match = root.findOne((node) => node.type === 'TEXT' && node.name === name);
  return match?.type === 'TEXT' ? match : null;
}

async function loadTextFonts(node: TextNode): Promise<void> {
  if (node.fontName !== figma.mixed) {
    await figma.loadFontAsync(node.fontName);
    return;
  }

  const fonts = node.getRangeAllFontNames(0, node.characters.length);
  const uniqueFonts = new Map<string, FontName>();
  for (const font of fonts) {
    uniqueFonts.set(`${font.family}\u0000${font.style}`, font);
  }
  await Promise.all([...uniqueFonts.values()].map((font) => figma.loadFontAsync(font)));
}

async function setText(node: TextNode, value: string): Promise<void> {
  await loadTextFonts(node);
  node.characters = value;
}

async function setTitleAndLink(
  node: TextNode,
  title: string,
  url: string,
): Promise<{ linkUpdated: boolean; linkError?: string }> {
  await setText(node, title);

  const trimmedUrl = url.trim();
  if (trimmedUrl === '') {
    node.setRangeHyperlink(0, title.length, null);
    return { linkUpdated: true };
  }

  if (!/^https?:\/\//i.test(trimmedUrl)) {
    node.setRangeHyperlink(0, title.length, null);
    return {
      linkUpdated: true,
      linkError: `URLの形式が不正なためリンクを削除しました: ${trimmedUrl}`,
    };
  }

  node.setRangeHyperlink(0, title.length, {
    type: 'URL',
    value: trimmedUrl,
  });
  return { linkUpdated: true };
}

function normalizeTime(value: string): string {
  const trimmed = value.trim();
  if (trimmed === '') return '0';

  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return '0';
  return String(parsed);
}

async function updateTitle(
  day: ComponentNode | InstanceNode,
  layerName: 'sun_short_title' | 'moon_short_title',
  title: string,
  url: string,
  date: number,
  result: ImportResult,
): Promise<void> {
  // An empty short title means the existing title and link must be preserved.
  if (title.trim() === '') return;

  const node = findTextNode(day, layerName);
  if (node === null) {
    result.errors.push(`${date}日: ${layerName} レイヤーが見つかりません`);
    return;
  }

  try {
    const linkResult = await setTitleAndLink(node, title, url);
    result.updatedTitles += 1;
    if (linkResult.linkUpdated) result.updatedLinks += 1;
    if (linkResult.linkError) result.errors.push(`${date}日: ${linkResult.linkError}`);
  } catch (error) {
    result.errors.push(`${date}日: ${layerName} の更新に失敗しました（${toErrorMessage(error)}）`);
  }
}

async function updateTime(
  day: ComponentNode | InstanceNode,
  layerName: 'sun_time' | 'moon_time',
  value: string,
  date: number,
  result: ImportResult,
): Promise<void> {
  const node = findTextNode(day, layerName);
  if (node === null) {
    result.errors.push(`${date}日: ${layerName} レイヤーが見つかりません`);
    return;
  }

  try {
    await setText(node, normalizeTime(value));
    result.updatedTimes += 1;
  } catch (error) {
    result.errors.push(`${date}日: ${layerName} の更新に失敗しました（${toErrorMessage(error)}）`);
  }
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function getDayDate(day: ComponentNode | InstanceNode): number | null {
  const dateNode = findTextNode(day, 'date');
  if (dateNode === null) return null;

  const parsed = Number.parseInt(dateNode.characters.trim(), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 31) return null;
  return parsed;
}

async function importCalendar(message: ImportMessage): Promise<void> {
  const result: ImportResult = {
    type: 'import-result',
    selectedDays: 0,
    matchedDays: 0,
    updatedTitles: 0,
    updatedTimes: 0,
    updatedLinks: 0,
    errors: [...message.warnings],
  };

  const selectedDays = figma.currentPage.selection.filter(
    (node): node is ComponentNode | InstanceNode =>
      (node.type === 'COMPONENT' || node.type === 'INSTANCE') && node.name === 'day',
  );
  result.selectedDays = selectedDays.length;

  const ignoredSelectionCount = figma.currentPage.selection.length - selectedDays.length;
  if (ignoredSelectionCount > 0) {
    result.errors.push(
      `選択中の${ignoredSelectionCount}件は、名前が day のコンポーネント／インスタンスではないため処理しませんでした`,
    );
  }

  if (selectedDays.length === 0) {
    result.errors.push('名前が day のコンポーネント／インスタンスを1件以上選択してください');
    figma.ui.postMessage(result);
    figma.notify('更新対象の day が選択されていません', { error: true });
    return;
  }

  const rowsByDate = new Map(message.rows.map((row) => [row.date, row]));

  for (const day of selectedDays) {
    const date = getDayDate(day);
    if (date === null) {
      result.errors.push(`${day.name}: 有効な date テキストレイヤーが見つかりません`);
      continue;
    }

    const row = rowsByDate.get(date);
    if (row === undefined) continue;
    result.matchedDays += 1;

    await updateTitle(
      day,
      'sun_short_title',
      row.sun_short_title,
      row.sun_url,
      date,
      result,
    );
    await updateTime(day, 'sun_time', row.sun_time, date, result);
    await updateTitle(
      day,
      'moon_short_title',
      row.moon_short_title,
      row.moon_url,
      date,
      result,
    );
    await updateTime(day, 'moon_time', row.moon_time, date, result);
  }

  figma.ui.postMessage(result);

  const summary = `${result.matchedDays}日分を更新しました`;
  figma.notify(result.errors.length > 0 ? `${summary}（警告あり）` : summary, {
    error: result.matchedDays === 0,
  });
}

figma.ui.onmessage = async (message: PluginMessage) => {
  if (message.type === 'cancel') {
    figma.closePlugin();
    return;
  }

  if (message.type === 'import-calendar') {
    try {
      await importCalendar(message);
    } catch (error) {
      const result: ImportResult = {
        type: 'import-result',
        selectedDays: 0,
        matchedDays: 0,
        updatedTitles: 0,
        updatedTimes: 0,
        updatedLinks: 0,
        errors: [`予期しないエラーが発生しました（${toErrorMessage(error)}）`],
      };
      figma.ui.postMessage(result);
      figma.notify('CSVの反映に失敗しました', { error: true });
    }
  }
};
