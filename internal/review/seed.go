package review

// Seed 预置两份文档及其审阅条目，便于直接演示文档间时间线隔离。
func Seed(s *Store) {
	s.AddDocument("doc-alpha", "合同审阅 · Alpha", []ReviewItem{
		{ID: "a-1", Title: "甲方付款条款", Status: "待审阅", Reviewer: "王敏", Score: 82},
		{ID: "a-2", Title: "保密违约责任", Status: "待审阅", Reviewer: "李强", Score: 65},
		{ID: "a-3", Title: "知识产权归属", Status: "已通过", Reviewer: "王敏", Score: 91},
		{ID: "a-4", Title: "争议解决方式", Status: "有异议", Reviewer: "赵磊", Score: 58},
		{ID: "a-5", Title: "交付验收标准", Status: "已通过", Reviewer: "李强", Score: 77},
		{ID: "a-6", Title: "不可抗力范围", Status: "有异议", Reviewer: "王敏", Score: 70},
	})
	s.AddDocument("doc-beta", "合规审阅 · Beta", []ReviewItem{
		{ID: "b-1", Title: "数据出境评估", Status: "待审阅", Reviewer: "陈静", Score: 88},
		{ID: "b-2", Title: "用户授权链路", Status: "有异议", Reviewer: "陈静", Score: 61},
		{ID: "b-3", Title: "供应商资质", Status: "已通过", Reviewer: "周航", Score: 94},
		{ID: "b-4", Title: "留存期限策略", Status: "待审阅", Reviewer: "周航", Score: 73},
	})
}
