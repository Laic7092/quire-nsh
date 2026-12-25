import { effect, List, safeArea, Scroll, signal, Text, View, type Accessor } from "nsh";
import { Input, Switch } from "nsh/base";
import trashIcon from "../icons/trash.svg";
import {
  removeReplaceRules,
  replaceRuleTitle,
  setReplaceRulesEnabled,
  type ReplaceRule,
} from "../legado/replace";
import { EmptyState } from "../ui/EmptyState";
import { IconButton } from "../ui/IconButton";
import { Sheet } from "../ui/Sheet";
import { TAB_PAGE_BOTTOM, touchHitSlop } from "../ui/tokens";

export function ReplaceRulesPanel(props: {
  rules: Accessor<ReplaceRule[]>;
  onEdit: (rule: ReplaceRule) => void;
}) {
  const tagsOf = (rule: ReplaceRule): string => {
    const tags: string[] = [];
    if (rule.isRegex) tags.push("正则");
    if (rule.scopeContent) tags.push("正文");
    if (rule.scopeTitle) tags.push("标题");
    if (rule.scope) tags.push(`范围 ${rule.scope}`);
    if (rule.excludeScope) tags.push(`排除 ${rule.excludeScope}`);
    return tags.length > 0 ? tags.join(" · ") : "未限定范围";
  };

  return (
    <List
      class="flex-1"
      testID="replace-rule-list"
      each={props.rules()}
      keyExtractor={(rule) => String(rule.id)}
      contentStyle={{ paddingBottom: TAB_PAGE_BOTTOM + safeArea().bottom }}
      separator={<View class="mx-4 h-px bg-border" />}
      empty={
        <EmptyState
          testID="replace-rules-empty"
          style={{ paddingVertical: 48 }}
          title="还没有净化规则"
          note="可以新建规则，或在导入书源时一并导入净化规则"
        />
      }
    >
      {(rule, index) => (
        <View
          testID={`replace-row-${index()}`}
          class="flex-row items-center gap-2.5 px-2 py-2.5"
        >
          <Switch
            testID={`replace-toggle-${index()}`}
            accessibilityLabel={`${rule().isEnabled ? "禁用" : "启用"} ${replaceRuleTitle(rule())}`}
            checked={rule().isEnabled}
            onChange={(event) =>
              void setReplaceRulesEnabled([String(rule().id)], event.checked)
            }
            trackClass="h-7 w-12 rounded-full bg-muted p-0.5 checked:bg-primary"
            thumbClass="h-6 w-6 rounded-full bg-white transition-transform checked:translate-x-5"
          />
          <View
            testID={`replace-row-info-${index()}`}
            role="button"
            accessibilityLabel={`编辑 ${replaceRuleTitle(rule())}`}
            onPress={() => props.onEdit(rule())}
            class="flex-1 gap-1 rounded-lg py-1 active:bg-muted"
          >
            <Text class="text-base font-medium text-foreground" style={{ numberOfLines: 1 }}>
              {replaceRuleTitle(rule())}
            </Text>
            <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
              {`${rule().pattern || "空"} → ${rule().replacement || "（删除）"}`}
            </Text>
            <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
              {tagsOf(rule())}
            </Text>
          </View>
          <IconButton
            testID={`replace-delete-${index()}`}
            icon={trashIcon}
            label={`删除 ${replaceRuleTitle(rule())}`}
            tone="muted"
            surface={{ backgroundColor: "transparent" }}
            onPress={() => void removeReplaceRules([String(rule().id)])}
          />
        </View>
      )}
    </List>
  );
}

export function ReplaceRuleSheet(props: {
  open: Accessor<boolean>;
  rule: Accessor<ReplaceRule | null>;
  onOpenChange: (open: boolean) => void;
  onSave: (rule: ReplaceRule) => void;
}) {
  const name = signal("");
  const pattern = signal("");
  const replacement = signal("");
  const scope = signal("");
  const excludeScope = signal("");
  const isRegex = signal(false);
  const scopeTitle = signal(false);
  const scopeContent = signal(true);
  const showAdvanced = signal(false);

  effect(() => {
    const open = props.open();
    const rule = props.rule();
    if (!open || !rule) return;
    name.set(rule.name);
    pattern.set(rule.pattern);
    replacement.set(rule.replacement);
    scope.set(rule.scope ?? "");
    excludeScope.set(rule.excludeScope ?? "");
    isRegex.set(rule.isRegex);
    scopeTitle.set(rule.scopeTitle);
    scopeContent.set(rule.scopeContent);
    showAdvanced.set(false);
  });

  function submit() {
    const rule = props.rule();
    if (!rule) return;
    const trimmedPattern = pattern();
    if (!trimmedPattern.trim()) return;
    props.onSave({
      ...rule,
      name: name().trim(),
      pattern: trimmedPattern,
      replacement: replacement(),
      ...(scope().trim() ? { scope: scope().trim() } : { scope: undefined }),
      ...(excludeScope().trim()
        ? { excludeScope: excludeScope().trim() }
        : { excludeScope: undefined }),
      isRegex: isRegex(),
      scopeTitle: scopeTitle(),
      scopeContent: scopeContent(),
    });
  }

  return (
    <Sheet
      open={props.open()}
      onOpenChange={props.onOpenChange}
      title={props.rule()?.id ? "编辑净化规则" : "新建净化规则"}
      closeLabel="关闭"
      closeTestID="replace-sheet-close"
      onClose={() => props.onOpenChange(false)}
      onConfirm={submit}
      confirmLabel="保存"
      confirmTestID="replace-sheet-save"
      confirmDisabled={pattern().trim().length === 0}
      height="tall"
    >
      <Scroll class="flex-1" keyboardDismissMode="interactive">
        <View testID="replace-rule-sheet" class="gap-3 p-4" style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 16px)" }}>
          <View class="gap-1.5">
            <Text class="text-xs font-medium text-muted-foreground">规则名称</Text>
            <Input
              testID="replace-rule-name"
              accessibilityLabel="规则名称"
              value={name()}
              placeholder="例如：删除广告行"
              onChange={(event: { value: string }) => name.set(event.value)}
              class="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
            />
          </View>
          <View class="gap-1.5">
            <Text class="text-xs font-medium text-muted-foreground">匹配内容</Text>
            <Input
              testID="replace-rule-pattern"
              accessibilityLabel="匹配内容"
              value={pattern()}
              placeholder="要匹配的文字或正则表达式"
              multiline
              onChange={(event: { value: string }) => pattern.set(event.value)}
              class="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
            />
          </View>
          <View class="gap-1.5">
            <Text class="text-xs font-medium text-muted-foreground">替换为</Text>
            <Input
              testID="replace-rule-replacement"
              accessibilityLabel="替换为"
              value={replacement()}
              placeholder="留空表示删除匹配内容"
              multiline
              onChange={(event: { value: string }) => replacement.set(event.value)}
              class="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
            />
          </View>
          <Text
            testID="replace-rule-advanced-toggle"
            role="button"
            accessibilityLabel={showAdvanced() ? "收起高级设置" : "高级设置"}
            accessibilityState={{ expanded: showAdvanced() }}
            onPress={() => showAdvanced.set(!showAdvanced())}
            hitSlop={touchHitSlop(24)}
            class="min-h-11 self-start text-sm font-medium text-primary"
          >
            {showAdvanced() ? "收起高级设置" : "高级设置"}
          </Text>
          <If when={showAdvanced()}>
            <View class="gap-1.5">
              <Text class="text-xs font-medium text-muted-foreground">适用范围</Text>
              <Input
                testID="replace-rule-scope"
                accessibilityLabel="适用范围"
                value={scope()}
                placeholder="例如：book:某本书 / source:某来源"
                onChange={(event: { value: string }) => scope.set(event.value)}
                class="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
              <Input
                testID="replace-rule-exclude-scope"
                accessibilityLabel="排除范围"
                value={excludeScope()}
                placeholder="排除范围，可选"
                onChange={(event: { value: string }) => excludeScope.set(event.value)}
                class="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            </View>
          </If>
          <View class="gap-2 rounded-xl border border-border p-3">
            <View class="flex-row items-center justify-between gap-3">
              <Text class="text-sm text-foreground">正则表达式</Text>
              <Switch
                testID="replace-rule-regex"
                checked={isRegex()}
                accessibilityLabel="正则表达式"
                onChange={(event) => isRegex.set(event.checked)}
                trackClass="h-7 w-12 rounded-full bg-muted p-0.5 checked:bg-primary"
                thumbClass="h-6 w-6 rounded-full bg-white transition-transform checked:translate-x-5"
              />
            </View>
            <View class="flex-row items-center justify-between gap-3">
              <Text class="text-sm text-foreground">作用正文</Text>
              <Switch
                testID="replace-rule-content"
                checked={scopeContent()}
                accessibilityLabel="作用正文"
                onChange={(event) => scopeContent.set(event.checked)}
                trackClass="h-7 w-12 rounded-full bg-muted p-0.5 checked:bg-primary"
                thumbClass="h-6 w-6 rounded-full bg-white transition-transform checked:translate-x-5"
              />
            </View>
            <View class="flex-row items-center justify-between gap-3">
              <Text class="text-sm text-foreground">作用标题</Text>
              <Switch
                testID="replace-rule-title"
                checked={scopeTitle()}
                accessibilityLabel="作用标题"
                onChange={(event) => scopeTitle.set(event.checked)}
                trackClass="h-7 w-12 rounded-full bg-muted p-0.5 checked:bg-primary"
                thumbClass="h-6 w-6 rounded-full bg-white transition-transform checked:translate-x-5"
              />
            </View>
          </View>
        </View>
      </Scroll>
    </Sheet>
  );
}
