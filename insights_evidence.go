package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net/http"
	"slices"
)

const maxInsightsDemos = 8
const maxInsightsEvidenceBytes = 256 << 10

type insightsError struct {
	status  int
	message string
}

func (e *insightsError) Error() string { return e.message }

func writeInsightsError(w http.ResponseWriter, err error) {
	var e *insightsError
	switch {
	case errors.As(err, &e):
		apiError(w, e.status, e.message)
	case errors.Is(err, context.DeadlineExceeded):
		apiError(w, http.StatusGatewayTimeout, "生成比赛证据超时，请缩小选场范围")
	case errors.Is(err, context.Canceled):
		apiError(w, http.StatusRequestTimeout, "请求已取消")
	default:
		apiError(w, http.StatusInternalServerError, "生成比赛证据失败")
	}
}

func (req insightsRequest) validate() error {
	if len(req.DemoIDs) == 0 || len(req.DemoIDs) > maxInsightsDemos {
		return &insightsError{400, "请选择 1–8 场录像"}
	}
	if req.PlayerID != "" && req.Team != "" || len(req.PlayerID) > 256 || len(req.Team) > 512 {
		return &insightsError{400, "请选择一个有效的玩家 ID 或队伍 ID，两者不能同时指定"}
	}
	seen := make(map[string]bool)
	for _, id := range req.DemoIDs {
		if id == "sample" && len(req.DemoIDs) != 1 {
			return &insightsError{400, "合成示例只能单独分析"}
		}
		if (id != "sample" && !validSessionID(id)) || seen[id] {
			return &insightsError{400, "录像 ID 无效或重复"}
		}
		seen[id] = true
	}
	return nil
}

func (a *app) insightsEvidence(w http.ResponseWriter, r *http.Request) {
	var req insightsRequest
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&req) != nil || decoder.Decode(new(any)) != io.EOF {
		apiError(w, 400, "分析请求须为包含 demoIds 的 JSON 对象")
		return
	}
	ctx := r.Context()
	if r.URL.Query().Get("lang") == "en" {
		ctx = context.WithValue(ctx, localeContextKey{}, "en")
	}
	report, err := a.buildInsightsEvidence(ctx, req)
	if err != nil {
		writeInsightsError(w, err)
		return
	}
	jsonResponse(w, 200, report)
}

func (a *app) buildInsightsEvidence(ctx context.Context, req insightsRequest) (*insightsReport, error) {
	if err := req.validate(); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	stopApp := context.AfterFunc(a.ctx, cancel)
	defer stopApp()
	report := &insightsReport{
		StatisticsVersion: StatisticsVersion,
		Players:           []insightsPlayer{}, Teams: []insightsTeam{},
		Notes: []string{
			"样本为所选录像。matches[].roundCount 为该录像的有效回合数；玩家与队伍的 matches 只统计其出现的比赛。稳定 Steam ID 可跨录像合并，其余玩家 ID 按录像隔离。队伍依战队名或阵容识别，换边按每回合归属。",
			"recordedKills 和 recordedDeaths 是统计页记录的事件计数，可能含回合外、非敌对或无法计分的事件。gunNetScore 仅累加 scoredGunKills 次枪械对位计分。",
			"verifiedImpact 为有完整开局与回合结果的可核验样本，缺少覆盖时为 null。净影响为 killPoints 与负数 deathPoints 之和；每回合影响的分母为 verifiedImpact.rounds。openingDeaths 为计入复盘模型的敌对首死。它们是录像内复盘指标，不能直接换算段位或全服百分位。",
			"队伍胜率用同侧 wonRounds / decidedRounds，分母为 0 时未知。openingExamples 每场最多给出前四次符合筛选的可核验敌对首死，demoSeconds 为录像绝对秒数。",
			"afterOpeningKill 和 afterOpeningDeath 分别统计队伍取得首杀、遭遇首死后赢下的回合与样本数，仅包含可核验的敌对开局交锋。sourceWarningCount 为录像原始警告数，可在回放中查看数据限制。",
		},
	}
	players := make(map[string]insightsPlayer)
	teams := make(map[string]insightsTeam)
	var snapshots []statisticsSnapshot
	spatial := newSpatialBuilder()
	for _, id := range req.DemoIDs {
		match, synthetic, snapshot, err := a.insightsMatchForID(ctx, id, req, spatial)
		if err != nil {
			return nil, err
		}
		if synthetic && len(req.DemoIDs) != 1 {
			return nil, &insightsError{400, "合成录像只能单独分析"}
		}
		report.Synthetic = synthetic
		report.Matches = append(report.Matches, match)
		for _, p := range match.Players {
			total := players[p.ID]
			total.add(p)
			players[p.ID] = total
		}
		for _, t := range match.Teams {
			total := teams[t.ID]
			total.ID, total.Name = t.ID, t.Name
			total.Matches++
			total.CT.add(t.CT)
			total.T.add(t.T)
			total.AfterOpeningKill.Rounds += t.AfterOpeningKill.Rounds
			total.AfterOpeningKill.Wins += t.AfterOpeningKill.Wins
			total.AfterOpeningDeath.Rounds += t.AfterOpeningDeath.Rounds
			total.AfterOpeningDeath.Wins += t.AfterOpeningDeath.Wins
			teams[t.ID] = total
		}
		if snapshot.job != nil {
			snapshots = append(snapshots, snapshot)
		}
	}
	for _, snapshot := range snapshots {
		if !a.currentStatisticsSnapshot(snapshot) {
			return nil, staleInsights()
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if (req.PlayerID != "" && len(players) == 0) || (req.Team != "" && len(teams) == 0) {
		return nil, &insightsError{422, "所选录像没有该目标，请从未筛选证据中的 players 或 teams 选择 ID"}
	}
	for _, id := range slices.Sorted(maps.Keys(players)) {
		report.Players = append(report.Players, players[id])
	}
	for _, id := range slices.Sorted(maps.Keys(teams)) {
		report.Teams = append(report.Teams, teams[id])
	}
	if report.Synthetic {
		report.Notes = append(report.Notes, "合成示例仅供验证功能，不能据此评价真实选手或战队。")
	}
	report.Spatial = spatial.report()
	if err := report.fitSize(maxInsightsEvidenceBytes); err != nil {
		return nil, err
	}
	return report, nil
}

func (r *insightsReport) fitSize(maxBytes int) error {
	for {
		encoded, err := json.Marshal(r)
		if err != nil || len(encoded) <= maxBytes {
			return err
		}
		shortened := false
		for i := range r.Spatial.Groups {
			g := &r.Spatial.Groups[i]
			if n := len(g.Cells); n > 1 {
				g.Cells = g.Cells[:max(1, n*2/3)]
				shortened = true
			}
			if snapshot := g.OpeningAt15; snapshot != nil && len(snapshot.Cells) > 1 {
				snapshot.Cells = snapshot.Cells[:max(1, len(snapshot.Cells)*2/3)]
				shortened = true
			}
			if n := len(g.Moves); n > 1 {
				g.Moves = g.Moves[:max(1, n*2/3)]
				shortened = true
			}
		}
		if !shortened {
			return &insightsError{422, "所选录像产生的证据超过容量，请减少场数或指定玩家、队伍"}
		}
	}
}

func staleInsights() error {
	return &insightsError{409, "录像已更新或移除，请重新选择并重试"}
}

// Decode and derive one recording at a time; share the normal statistics
// concurrency limit so an Agent cannot load a second full replay alongside it.
func (a *app) withDecodedMatch(ctx context.Context, id string, visit func(*DemoData) error) (statisticsSnapshot, error) {
	return a.withMatchSnapshot(ctx, id, func(snapshot statisticsSnapshot) error {
		d, err := a.decodeSnapshot(ctx, snapshot, readStatisticsDemo)
		if err != nil {
			return err
		}
		return visit(d)
	})
}

func (a *app) withMatchSnapshot(ctx context.Context, id string, visit func(statisticsSnapshot) error) (statisticsSnapshot, error) {
	var snapshot statisticsSnapshot
	if id != "sample" {
		a.mu.Lock()
		j := a.viewerJobLocked(ctx, id)
		a.mu.Unlock()
		if j == nil {
			return snapshot, &insightsError{404, "所选录像不存在：" + id}
		}
		j.mu.Lock()
		if j.Status != "ready" {
			j.mu.Unlock()
			return snapshot, &insightsError{409, "所选录像尚未完成解析：" + id}
		}
		snapshot = statisticsSnapshot{job: j, id: j.ID, revision: j.Revision, file: j.result, mapName: j.Map}
		j.mu.Unlock()
	}
	select {
	case a.statisticsGate <- struct{}{}:
		defer func() { <-a.statisticsGate }()
	case <-ctx.Done():
		return snapshot, ctx.Err()
	}
	if err := ctx.Err(); err != nil {
		return snapshot, err
	}
	if snapshot.job != nil && !a.currentStatisticsSnapshot(snapshot) {
		return snapshot, staleInsights()
	}
	err := visit(snapshot)
	if snapshot.job != nil && !a.currentStatisticsSnapshot(snapshot) {
		return snapshot, staleInsights()
	}
	return snapshot, err
}

func (a *app) decodeSnapshot(ctx context.Context, snapshot statisticsSnapshot, read func(context.Context, statisticsSnapshot) (*DemoData, error)) (*DemoData, error) {
	if snapshot.job == nil {
		language, _ := ctx.Value(localeContextKey{}).(string)
		return sampleDemoForLanguage(language), nil
	}
	d, err := read(ctx, snapshot)
	if !a.currentStatisticsSnapshot(snapshot) {
		return nil, staleInsights()
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if err != nil {
		return nil, &insightsError{500, "录像缓存无法读取，请重新解析：" + snapshot.id}
	}
	return d, nil
}

func (a *app) insightsMatchForID(ctx context.Context, id string, req insightsRequest, spatial *spatialBuilder) (insightsMatch, bool, statisticsSnapshot, error) {
	var match insightsMatch
	var synthetic bool
	snapshot, err := a.withDecodedMatch(ctx, id, func(d *DemoData) error {
		stats := BuildStatistics(d)
		if err := ctx.Err(); err != nil {
			return err
		}
		match = summarizeInsightsMatch(d, stats, req)
		synthetic = d.Synthetic
		return spatial.observe(ctx, d, stats, req)
	})
	match.Revision = snapshot.revision
	return match, synthetic, snapshot, err
}
