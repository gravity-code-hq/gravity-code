import type { RadarFollowUp, RadarSlackAction } from "@gravity/protocol/radar/types";
import { Bot, ExternalLink } from "lucide-react-native";
import { useCallback, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { buttonIconSize, CONTROL_HEIGHTS } from "@/components/ui/control-geometry";
import { StatusBadge } from "@/components/ui/status-badge";
import {
  RADAR_ACTIVITY_PAGE_SIZE,
  describeRadarSlackAction,
  radarTurnOutcomeBadge,
  radarTurnStepLabelKey,
  type RadarActivity,
  type RadarActivityItem,
} from "@/radar/activity";
import { slackTsToDate } from "@/radar/checks";
import { settingsStyles } from "@/styles/settings";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { openExternalUrl } from "@/utils/open-external-url";
import { formatMessageTimestamp, formatTimeAgo } from "@/utils/time";

/**
 * Task turns, newest first: what each one answered, what it posted to Slack,
 * and how it ended. This is where the user checks what Radar said and where.
 */
export function RadarActivityList({
  activity,
  now,
}: {
  activity: RadarActivity;
  now: number;
}): ReactElement {
  const { t } = useTranslation();

  if (activity.items.length === 0) {
    return (
      <View style={styles.centered} testID="radar-activity-empty">
        <Text style={styles.message}>{t("radar.activity.empty")}</Text>
        <Text style={styles.message}>{t("radar.activity.emptyHint")}</Text>
      </View>
    );
  }

  return (
    <View style={styles.list} testID="radar-activity-list">
      <View style={settingsStyles.card}>
        {activity.items.map((item, index) => (
          <RadarTurnRow key={item.key} item={item} now={now} isFirst={index === 0} />
        ))}
      </View>
      {activity.isLimited ? (
        <Text style={styles.limitNote} testID="radar-activity-limited">
          {t("radar.activity.limited", { count: RADAR_ACTIVITY_PAGE_SIZE })}
        </Text>
      ) : null}
    </View>
  );
}

function RadarTurnRow({
  item,
  now,
  isFirst,
}: {
  item: RadarActivityItem;
  now: number;
  isFirst: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const { serverId, task, turn } = item;
  const { agentId, workspaceId } = task;
  const endedAt = new Date(turn.endedAt);
  const nowDate = new Date(now);
  const stepLabelKey = radarTurnStepLabelKey(turn.step);
  const badge = radarTurnOutcomeBadge(turn.outcome);
  const meta = [
    item.channel,
    stepLabelKey ? t(stepLabelKey) : turn.step,
    formatMessageTimestamp(endedAt, nowDate),
    formatTimeAgo(endedAt, nowDate),
  ].join(" · ");

  const openAgent = useCallback(() => {
    if (agentId) {
      navigateToAgent({ serverId, agentId, workspaceId, pin: true });
    }
  }, [agentId, serverId, workspaceId]);

  return (
    <View
      style={[styles.turnRow, !isFirst && settingsStyles.rowBorder]}
      testID={`radar-turn-row-${turn.id}`}
    >
      <View style={styles.header}>
        <View style={styles.textGroup}>
          <Text style={settingsStyles.rowTitle} numberOfLines={2}>
            {task.summary}
          </Text>
          <Text style={settingsStyles.rowHint} numberOfLines={1}>
            {meta}
          </Text>
        </View>
        <View style={styles.trailing}>
          <StatusBadge
            label={badge.labelKey ? t(badge.labelKey) : turn.outcome}
            variant={badge.variant}
          />
          <View style={styles.linkSlot}>
            {agentId ? (
              <Button
                variant="ghost"
                size="xs"
                leftIcon={Bot}
                onPress={openAgent}
                accessibilityLabel={t("radar.task.openAgentLabel", { summary: task.summary })}
                testID={`radar-turn-open-agent-${turn.id}`}
              />
            ) : null}
          </View>
        </View>
      </View>
      <View style={styles.rail}>
        {turn.followUp ? <RadarTurnQuestion followUp={turn.followUp} now={now} /> : null}
        {turn.actions.map((action) => (
          <RadarSlackActionRow
            key={action.id}
            action={action}
            threadPermalink={task.permalink}
            now={now}
            testID={`radar-turn-action-${turn.id}-${action.id}`}
          />
        ))}
        {turn.actions.length === 0 ? (
          <Text style={styles.railHint} testID={`radar-turn-no-actions-${turn.id}`}>
            {t("radar.activity.noActions")}
          </Text>
        ) : null}
      </View>
      {turn.note ? (
        <Text
          style={turn.outcome === "failed" ? settingsStyles.rowError : settingsStyles.rowHint}
          testID={`radar-turn-note-${turn.id}`}
        >
          {turn.note}
        </Text>
      ) : null}
    </View>
  );
}

/** The thread reply a follow-up turn answered, so the reply under it has its context. */
function RadarTurnQuestion({
  followUp,
  now,
}: {
  followUp: RadarFollowUp;
  now: number;
}): ReactElement {
  const { t } = useTranslation();
  const author = followUp.author ?? t("radar.checks.message.unknownAuthor");
  const postedAt = slackTsToDate(followUp.ts);
  const meta = postedAt ? `${author} · ${formatMessageTimestamp(postedAt, new Date(now))}` : author;

  return (
    <View style={styles.textGroup}>
      <Text style={styles.railHint} numberOfLines={1}>
        {meta}
      </Text>
      <Text style={styles.quote} numberOfLines={4}>
        {followUp.text}
      </Text>
    </View>
  );
}

function RadarSlackActionRow({
  action,
  threadPermalink,
  now,
  testID,
}: {
  action: RadarSlackAction;
  /** The task's original message, opened when Slack returned no link for the reply. */
  threadPermalink: string | null;
  now: number;
  testID: string;
}): ReactElement {
  const { t } = useTranslation();
  const line = describeRadarSlackAction(action);
  const permalink = line.kind === "reaction" ? null : (action.permalink ?? threadPermalink);
  const postedAt = line.kind === "reply" && action.ts ? slackTsToDate(action.ts) : null;
  const openInSlack = useCallback(() => {
    if (permalink) {
      void openExternalUrl(permalink);
    }
  }, [permalink]);

  let label: string;
  if (line.kind === "reaction") {
    label = t(line.labelKey, { emoji: line.emoji });
  } else if (line.kind === "reply") {
    label = t(line.labelKey);
  } else {
    label = line.label;
  }
  const meta = postedAt ? `${label} · ${formatMessageTimestamp(postedAt, new Date(now))}` : label;

  return (
    <View style={styles.actionRow} testID={testID}>
      <View style={styles.textGroup}>
        <Text style={styles.railHint} numberOfLines={1}>
          {meta}
          {line.sent ? null : (
            <Text style={styles.notSent}>{` · ${t("radar.activity.action.notSent")}`}</Text>
          )}
        </Text>
        {line.kind === "reaction" ? null : (
          <Text style={settingsStyles.rowTitle} selectable>
            {line.text}
          </Text>
        )}
      </View>
      <View style={styles.linkSlot}>
        {permalink && line.sent ? (
          <Button
            variant="ghost"
            size="xs"
            leftIcon={ExternalLink}
            onPress={openInSlack}
            accessibilityLabel={t("radar.activity.openReply")}
            testID={`${testID}-open`}
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  centered: {
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[8],
  },
  message: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  list: {
    gap: theme.spacing[3],
  },
  // The settings row's padding, stacked: a turn is a header, its Slack rail, and a note.
  turnRow: {
    paddingVertical: theme.spacing[4],
    paddingHorizontal: theme.spacing[4],
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[3],
  },
  textGroup: {
    flex: 1,
    minWidth: 0,
  },
  trailing: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  // The same second rail the check list sets its messages on.
  rail: {
    marginTop: theme.spacing[3],
    paddingLeft: theme.spacing[3],
    borderLeftWidth: 1,
    borderLeftColor: theme.colors.border,
    gap: theme.spacing[3],
  },
  railHint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  quote: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  notSent: {
    color: theme.colors.statusDanger,
  },
  actionRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[3],
  },
  // The box of an icon-only `xs` button, held on a line with nothing to open
  // so text wraps at one edge down the whole row.
  linkSlot: {
    width: buttonIconSize.xs + theme.spacing[3] * 2 + 2,
    height: CONTROL_HEIGHTS.tight,
  },
  limitNote: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    textAlign: "center",
  },
}));
