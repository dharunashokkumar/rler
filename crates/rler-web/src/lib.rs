use gloo_net::http::Request;
use serde::{Deserialize, Serialize};
use wasm_bindgen_futures::spawn_local;
use web_sys::{HtmlInputElement, HtmlSelectElement};
use yew::prelude::*;
use yew::TargetCast;

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Company {
    symbol: String,
    yahoo_symbol: String,
    name: String,
    isin: String,
    listed_on: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
struct CompaniesResponse {
    companies: Vec<Company>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    initial_value: f64,
    final_value: f64,
    total_return_pct: f64,
    buy_hold_return_pct: f64,
    max_drawdown_pct: f64,
    trades: usize,
    invalid_actions: usize,
    candles_evaluated: usize,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RunResponse {
    symbol: Option<String>,
    candles: Option<usize>,
    model_path: Option<String>,
    report_path: Option<String>,
    feature_rows: Option<usize>,
    q_states: Option<usize>,
    summary: Option<Summary>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RunRequest {
    symbol: String,
    yahoo_symbol: String,
    raw_symbol: String,
    data_source: String,
    csv_path: String,
    yahoo_range: String,
    test_days: f64,
    initial_cash: f64,
    transaction_cost_bps: f64,
    episodes: usize,
    max_drawdown_pct: f64,
    online_learning: bool,
}

#[function_component(App)]
fn app() -> Html {
    let companies = use_state(Vec::<Company>::new);
    let selected = use_state(|| None::<Company>);
    let query = use_state(String::new);
    let busy = use_state(|| false);
    let status = use_state(|| "ready".to_string());
    let result = use_state(|| None::<RunResponse>);
    let data_source = use_state(|| "sample".to_string());
    let csv_path = use_state(|| "data/sample_15m.csv".to_string());
    let yahoo_range = use_state(|| "60d".to_string());
    let test_days = use_state(|| "1".to_string());
    let initial_cash = use_state(|| "100000".to_string());
    let transaction_cost_bps = use_state(|| "5".to_string());
    let episodes = use_state(|| "120".to_string());
    let max_drawdown_pct = use_state(|| "0.15".to_string());

    {
        let companies = companies.clone();
        let selected = selected.clone();
        use_effect_with((), move |_| {
            spawn_local(async move {
                if let Ok(payload) = get_companies("").await {
                    if selected.is_none() {
                        selected.set(payload.companies.first().cloned());
                    }
                    companies.set(payload.companies);
                }
            });
            || ()
        });
    }

    let on_search = {
        let query = query.clone();
        let companies = companies.clone();
        let selected = selected.clone();
        Callback::from(move |event: InputEvent| {
            let input: HtmlInputElement = event.target_unchecked_into();
            let value = input.value();
            query.set(value.clone());
            let companies = companies.clone();
            let selected = selected.clone();
            spawn_local(async move {
                if let Ok(payload) = get_companies(&value).await {
                    if selected.is_none() {
                        selected.set(payload.companies.first().cloned());
                    }
                    companies.set(payload.companies);
                }
            });
        })
    };

    let run_button = |label: &'static str, action: &'static str, class_name: &'static str| {
        let selected = selected.clone();
        let busy = busy.clone();
        let status = status.clone();
        let result = result.clone();
        let data_source = data_source.clone();
        let csv_path = csv_path.clone();
        let yahoo_range = yahoo_range.clone();
        let test_days = test_days.clone();
        let initial_cash = initial_cash.clone();
        let transaction_cost_bps = transaction_cost_bps.clone();
        let episodes = episodes.clone();
        let max_drawdown_pct = max_drawdown_pct.clone();
        html! {
            <button class={class_name} disabled={*busy || selected.is_none()} onclick={Callback::from(move |_| {
                let Some(company) = (*selected).clone() else { return; };
                busy.set(true);
                status.set(format!("running {action}"));
                let busy = busy.clone();
                let status = status.clone();
                let result = result.clone();
                let payload = RunRequest {
                    symbol: company.yahoo_symbol.clone(),
                    yahoo_symbol: company.yahoo_symbol,
                    raw_symbol: company.symbol,
                    data_source: (*data_source).clone(),
                    csv_path: (*csv_path).clone(),
                    yahoo_range: (*yahoo_range).clone(),
                    test_days: parse_f64(&test_days, 1.0),
                    initial_cash: parse_f64(&initial_cash, 100000.0),
                    transaction_cost_bps: parse_f64(&transaction_cost_bps, 5.0),
                    episodes: parse_usize(&episodes, 120),
                    max_drawdown_pct: parse_f64(&max_drawdown_pct, 0.15),
                    online_learning: true,
                };
                spawn_local(async move {
                    match post_action(action, &payload).await {
                        Ok(response) => {
                            status.set(format!("{action} complete"));
                            result.set(Some(response));
                        }
                        Err(error) => status.set(error),
                    }
                    busy.set(false);
                });
            })}>{ label }</button>
        }
    };

    html! {
        <div class="app">
            <aside class="sidebar">
                <h1>{ "RLER" }</h1>
                <input class="search" value={(*query).clone()} oninput={on_search} placeholder="Search NSE companies" />
                <div class="companies">
                    { for companies.iter().map(|company| {
                        let is_selected = (*selected).as_ref().map(|c| c.symbol.as_str()) == Some(company.symbol.as_str());
                        let selected = selected.clone();
                        let company_for_click = company.clone();
                        html! {
                            <button class={classes!("company", if is_selected { "selected" } else { "" })} onclick={Callback::from(move |_| selected.set(Some(company_for_click.clone())))}>
                                <strong>{ &company.symbol }</strong>
                                <span>{ &company.name }</span>
                                <span>{ format!("{} / {}", company.yahoo_symbol, company.listed_on) }</span>
                            </button>
                        }
                    }) }
                </div>
            </aside>
            <section class="workspace">
                <div class="topbar">
                    <h2>{ (*selected).as_ref().map(|c| c.name.clone()).unwrap_or_else(|| "Select a company".to_string()) }</h2>
                    <div class="muted">{ (*selected).as_ref().map(|c| format!("{} / {}", c.yahoo_symbol, c.isin)).unwrap_or_default() }</div>
                </div>
                <div class="panel controls">
                    <label>{ "Source" }
                        <select value={(*data_source).clone()} onchange={state_from_select(data_source.clone())}>
                            <option value="sample">{ "Sample candles" }</option>
                            <option value="yahoo">{ "Free Yahoo 15m" }</option>
                            <option value="csv">{ "Custom CSV path" }</option>
                        </select>
                    </label>
                    <label>{ "CSV path" }<input value={(*csv_path).clone()} oninput={state_from_input(csv_path.clone())} /></label>
                    <label>{ "Yahoo range" }<input value={(*yahoo_range).clone()} oninput={state_from_input(yahoo_range.clone())} /></label>
                    <label>{ "Test days" }<input value={(*test_days).clone()} oninput={state_from_input(test_days.clone())} /></label>
                    <label>{ "Initial cash" }<input value={(*initial_cash).clone()} oninput={state_from_input(initial_cash.clone())} /></label>
                    <label>{ "Cost bps" }<input value={(*transaction_cost_bps).clone()} oninput={state_from_input(transaction_cost_bps.clone())} /></label>
                    <label>{ "Episodes" }<input value={(*episodes).clone()} oninput={state_from_input(episodes.clone())} /></label>
                    <label>{ "Max drawdown" }<input value={(*max_drawdown_pct).clone()} oninput={state_from_input(max_drawdown_pct.clone())} /></label>
                    <div class="actions">
                        { run_button("Run backtest", "backtest", "") }
                        { run_button("Train model", "train", "secondary") }
                        { run_button("Paper replay", "paper", "secondary") }
                    </div>
                </div>
                <div class="panel">
                    <p class="muted">{ (*status).clone() }</p>
                    { render_result((*result).clone()) }
                </div>
            </section>
        </div>
    }
}

fn state_from_input(state: UseStateHandle<String>) -> Callback<InputEvent> {
    Callback::from(move |event: InputEvent| {
        let input: HtmlInputElement = event.target_unchecked_into();
        state.set(input.value());
    })
}

fn state_from_select(state: UseStateHandle<String>) -> Callback<Event> {
    Callback::from(move |event: Event| {
        let input: HtmlSelectElement = event.target_unchecked_into();
        state.set(input.value());
    })
}

fn render_result(result: Option<RunResponse>) -> Html {
    let Some(result) = result else {
        return html! { <p class="muted">{ "No run selected." }</p> };
    };
    let summary = result.summary.clone();
    html! {
        <>
            {
                if let Some(summary) = summary {
                    html! {
                        <div class="summary">
                            <div class="metric"><span>{ "Final value" }</span><strong>{ format!("{:.2}", summary.final_value) }</strong></div>
                            <div class="metric"><span>{ "Return" }</span><strong>{ format!("{:.3}%", summary.total_return_pct) }</strong></div>
                            <div class="metric"><span>{ "Drawdown" }</span><strong>{ format!("{:.3}%", summary.max_drawdown_pct) }</strong></div>
                            <div class="metric"><span>{ "Trades" }</span><strong>{ summary.trades }</strong></div>
                        </div>
                    }
                } else {
                    html! {}
                }
            }
            <pre class="json">{ serde_json::to_string_pretty(&serde_json::json!({
                "symbol": result.symbol,
                "candles": result.candles,
                "modelPath": result.model_path,
                "reportPath": result.report_path,
                "featureRows": result.feature_rows,
                "qStates": result.q_states
            })).unwrap_or_default() }</pre>
        </>
    }
}

async fn get_companies(query: &str) -> Result<CompaniesResponse, String> {
    Request::get(&format!("/api/companies?q={query}"))
        .send()
        .await
        .map_err(|error| error.to_string())?
        .json()
        .await
        .map_err(|error| error.to_string())
}

async fn post_action(action: &str, payload: &RunRequest) -> Result<RunResponse, String> {
    let response = Request::post(&format!("/api/{action}"))
        .header("content-type", "application/json")
        .json(payload)
        .map_err(|error| error.to_string())?
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.ok() {
        return Err(response
            .text()
            .await
            .unwrap_or_else(|_| "request failed".to_string()));
    }
    response.json().await.map_err(|error| error.to_string())
}

fn parse_f64(value: &UseStateHandle<String>, fallback: f64) -> f64 {
    value.parse().unwrap_or(fallback)
}

fn parse_usize(value: &UseStateHandle<String>, fallback: usize) -> usize {
    value.parse().unwrap_or(fallback)
}

#[wasm_bindgen::prelude::wasm_bindgen(start)]
pub fn run() {
    yew::Renderer::<App>::new().render();
}
