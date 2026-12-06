package server

import (
	"fmt"
	"time"
)

var base = time.Date(2026, 12, 6, 9, 0, 0, 0, time.Local)

type errSeed struct {
	biz, msg, stack, page, comp, entry, source string
	actions                                    []string
	minuteOffset                               int
}

const stackTypeError = `TypeError: Cannot read properties of undefined (reading 'price')
    at renderCart (cart.js:142:11)
    at CheckoutView.mount (checkout.js:58:3)
    at Router.dispatch (router.js:210:9)`

const stackRangeError = `RangeError: Invalid array length
    at paginate (list.js:77:15)
    at OrderList.refresh (orders.js:120:5)
    at WebSocket.onmessage (live.js:44:17)`

const stackNetwork = `Error: Network request failed
    at fetchProfile (api.js:33:13)
    at async ProfileCard.load (profile.js:91:1)`

func newScenario(id, name, desc string, seeds []errSeed) *Scenario {
	sc := &Scenario{
		ID: id, Name: name, Description: desc,
		Errors:  map[string]*ErrorRecord{},
		Groups:  map[string]*Group{},
		Batches: map[string]*BatchResult{},
		seen:    map[string]bool{},
	}
	for i, sd := range seeds {
		eid := fmt.Sprintf("%s-err-%03d", id, i+1)
		sc.Errors[eid] = &ErrorRecord{
			ID: eid, BizID: sd.biz, Message: sd.msg, Stack: sd.stack,
			Fingerprint: fingerprintOf(sd.stack),
			Page:        sd.page, Component: sd.comp, Entry: sd.entry, Source: sd.source,
			Actions:   sd.actions,
			Timestamp: base.Add(time.Duration(sd.minuteOffset) * time.Minute),
		}
	}
	return sc
}

func buildScenarios() []*Scenario {
	checkout := newScenario("checkout-spike", "结算页异常激增",
		"结算链路多页面共享全局上报入口，同一堆栈出现在不同业务编号下。",
		[]errSeed{
			{"ORD-1001", "Cannot read properties of undefined (reading 'price')", stackTypeError,
				"/checkout", "CartPanel", "global-handler", "/checkout",
				[]string{"click: 去结算", "input: 优惠券码", "click: 提交订单"}, 2},
			{"ORD-1002", "Cannot read properties of undefined (reading 'price')", stackTypeError,
				"/checkout", "CartPanel", "global-handler", "/checkout",
				[]string{"click: 去结算", "click: 提交订单"}, 5},
			{"ORD-1003", "Cannot read properties of undefined (reading 'price')", stackTypeError,
				"/cart", "MiniCart", "global-handler", "/cart",
				[]string{"click: 修改数量", "click: 去结算"}, 9},
			{"ORD-1004", "Invalid array length", stackRangeError,
				"/orders", "OrderList", "global-handler", "/orders",
				[]string{"scroll: 加载更多", "click: 只看未支付"}, 14},
			{"ORD-1005", "Invalid array length", stackRangeError,
				"/orders", "OrderList", "global-handler", "/orders",
				[]string{"click: 只看未支付"}, 21},
			{"ORD-1006", "Network request failed", stackNetwork,
				"/profile", "ProfileCard", "api-interceptor", "/profile",
				[]string{"route: 进入个人中心"}, 30},
		})

	live := newScenario("live-dashboard", "实时看板推送异常",
		"看板与订单页共用 WebSocket 上报入口，堆栈相同但用户操作路径不同。",
		[]errSeed{
			{"DASH-2001", "Invalid array length", stackRangeError,
				"/dashboard", "LiveGrid", "ws-reporter", "/dashboard",
				[]string{"route: 打开看板", "ws: 收到推送"}, 3},
			{"DASH-2002", "Invalid array length", stackRangeError,
				"/orders", "OrderList", "ws-reporter", "/orders",
				[]string{"click: 刷新列表", "ws: 收到推送"}, 8},
			{"DASH-2003", "Invalid array length", stackRangeError,
				"/orders", "OrderList", "ws-reporter", "/orders",
				[]string{"scroll: 加载更多"}, 12},
			{"DASH-2004", "Network request failed", stackNetwork,
				"/profile", "ProfileCard", "api-interceptor", "/profile",
				[]string{"click: 重新加载头像"}, 18},
		})
	return []*Scenario{checkout, live}
}
