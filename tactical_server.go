package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
)

func (a *app) tacticalSearch(w http.ResponseWriter, r *http.Request) {
	var q tacticalQuery
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&q); err != nil || decoder.Decode(&struct{}{}) != io.EOF {
		apiError(w, 400, "战术检索条件格式无效")
		return
	}
	if err := q.validate(); err != nil {
		apiError(w, 400, err.Error())
		return
	}
	id := r.PathValue("id")
	if id == "" {
		id = "sample"
	}
	ctx := r.Context()
	if id == "sample" && r.URL.Query().Get("lang") == "en" {
		ctx = context.WithValue(ctx, localeContextKey{}, "en")
	}
	var result *tacticalResult
	_, err := a.withDecodedMatch(ctx, id, func(d *DemoData) error {
		if d.Map != q.Map {
			return &insightsError{409, "录像地图与当前区域不一致"}
		}
		var err error
		result, err = searchTacticalRounds(ctx, d, q)
		return err
	})
	if err != nil {
		writeInsightsError(w, err)
		return
	}
	jsonResponse(w, 200, result)
}
