package copyqueue

import (
	"fmt"
	"time"
)

func (s *Service) bootstrap() {
	now := s.now()
	resources := DefaultResources(now)
	for _, resource := range resources {
		s.resources[resource.ID] = resource
	}
	s.mergeResourcesAsSourcesLocked(resources, now)
	s.addHistoryLocked("queue_seeded", "system",
		fmt.Sprintf("扫描 %d 个页面原文资源，聚合为 %d 个待翻译文案", len(resources), len(s.items)))

	heroItem, err := s.findItemByTaskLocked("TR-HERO-01")
	if err != nil {
		panic(err)
	}
	docsItem, err := s.findItemByTaskLocked("TR-DOCS-QS-01")
	if err != nil {
		panic(err)
	}

	oldHeroDraft := &TemporaryDraft{
		ID: "DRAFT-HERO-01", TaskID: "TR-HERO-01", ItemID: heroItem.ID,
		Text:      "Bring the team’s translation priorities into clear view.",
		Note:      "旧版本中的临时稿",
		Version:   1,
		UpdatedAt: now.Add(-3 * time.Hour),
	}
	oldDocsDraft := &TemporaryDraft{
		ID: "DRAFT-DOCS-QS-01", TaskID: "TR-DOCS-QS-01", ItemID: docsItem.ID,
		Text:      "Connect your localization queue in ten minutes.",
		Note:      "旧版本中的临时稿",
		Version:   1,
		UpdatedAt: now.Add(-3 * time.Hour),
	}
	s.drafts[oldHeroDraft.TaskID] = oldHeroDraft
	s.drafts[oldDocsDraft.TaskID] = oldDocsDraft

	if _, err := s.createVersionLocked("QV-OLD-20261206-01", "旧版本：恢复演练基线", "seed", now.Add(-3*time.Hour)); err != nil {
		panic(err)
	}

	if _, err := s.setLockedLocked(heroItem.ID, true, "system", now); err != nil {
		panic(err)
	}
	faqItem, err := s.findItemByTaskLocked("TR-PRICING-FAQ-EXPORT")
	if err != nil {
		panic(err)
	}
	deferUntil := now.Add(3 * 24 * time.Hour)
	if _, err := s.deferItemLocked(faqItem.ID, &deferUntil, "等待定价页 FAQ 文案确认", "system", now); err != nil {
		panic(err)
	}

	oldHeroDraft.Text = "Make the team’s localization priority queue easy to read."
	oldHeroDraft.Note = "当前临时稿，仅保存在排队模块"
	oldHeroDraft.BaseVersion = 1
	oldHeroDraft.Version = 2
	oldHeroDraft.UpdatedAt = now.Add(-12 * time.Minute)
	oldDocsDraft.Text = "Set up the localization priority queue in ten minutes."
	oldDocsDraft.Note = "当前临时稿，仅保存在排队模块"
	oldDocsDraft.BaseVersion = 1
	oldDocsDraft.Version = 2
	oldDocsDraft.UpdatedAt = now.Add(-8 * time.Minute)

	s.addHistoryLocked("draft_updated", "translator-a", "更新 TR-HERO-01 与 TR-DOCS-QS-01 的临时译稿")
	if _, err := s.createVersionLocked("QV-CURRENT-20261206-01", "当前排队基线", "baseline", now); err != nil {
		panic(err)
	}
	s.stateVersion = 2
}
