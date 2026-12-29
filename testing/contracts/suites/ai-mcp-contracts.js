import fs from 'fs';
import path from 'path';

/**
 * Suite 2: AI Multi-Agent LangGraph Engine <-> FastMCP Tools, Golden API & Config Contracts
 * Validates tool registry, Golden API REST contract, legacy + containerized MCP tool signatures,
 * MiniMax model wiring, and MCP URL configuration.
 */
export function runAiMcpSuite(rootDir, record) {
  const mcpDir = path.join(rootDir, 'mcp');
  const mcpContainersDir = path.join(mcpDir, 'mcp_containers');
  const aiAgentsDir = path.join(rootDir, 'ai/ajrasakha/agents');
  const goldenDir = path.join(rootDir, 'ai/ajrasakha/tools/golden');

  const readFile = (filePath) => {
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  };

  // ─── 1. Tool Registry Coverage Check ───
  const toolRegistryFile = path.join(aiAgentsDir, 'tool_registry.py');
  const registryContent = readFile(toolRegistryFile);

  const expectedSpecialistTools = [
    { name: 'gdb', desc: 'Golden Dataset Retriever' },
    { name: 'weather', desc: 'Weather Telemetry & Observations (new_weather_agent)' },
    { name: 'soil', desc: 'Soil Health & Fertilizer Calculator' },
    { name: 'daily_price', desc: 'Daily Mandi / Market Prices' },
    { name: 'schemes', desc: 'Government Agri-Schemes Engine' },
    { name: 'chemical_checker', desc: 'Agro-Chemical Safety Checker' },
  ];

  for (const t of expectedSpecialistTools) {
    const isImported = new RegExp(`from.*import.*${t.name}`).test(registryContent);
    const isInList = new RegExp(`tools_list\\s*=\\s*\\[[\\s\\S]*?${t.name}`).test(registryContent);

    record(
      'AI-MCP-Registry',
      `Specialist Tool: ${t.name}`,
      isImported && isInList ? 'PASS' : 'FAIL',
      isImported && isInList
        ? `Registered in main tool node (${t.desc})`
        : `Missing or unregistered tool (${t.desc})`
    );
  }

  const hasLocationLoader = /get_location_tool/.test(registryContent) && /MCP_URLS\["location"\]/.test(registryContent);
  const hasReviewerLoader = /get_reviewer_tool/.test(registryContent) && /MCP_URLS\.get\("reviewer"\)/.test(registryContent);
  record(
    'AI-MCP-Registry',
    'Dynamic MCP Loaders: location & reviewer',
    hasLocationLoader && hasReviewerLoader ? 'PASS' : 'FAIL',
    hasLocationLoader && hasReviewerLoader
      ? 'Verified dynamic MultiServerMCPClient loaders for location and reviewer MCPs'
      : 'Missing dynamic MCP loader in tool_registry.py'
  );

  // ─── 2. Golden DB REST API Contract (gdb_agent.py <-> golden_api.py) ───
  const gdbAgentContent = readFile(path.join(aiAgentsDir, 'gdb_agent.py'));
  const goldenApiContent = readFile(path.join(goldenDir, 'golden_api.py'));

  const agentUsesGoldenApi =
    /GOLDEN_API_URL/.test(gdbAgentContent) &&
    /_GDB_SEARCH_PATH\s*=\s*["']\/v1\/gdb\/search["']/.test(gdbAgentContent) &&
    /class\s+GDBInput\s*\(BaseModel\):[\s\S]*?rephrased_query:\s*str[\s\S]*?crop:\s*str[\s\S]*?state:\s*str/.test(
      gdbAgentContent
    );

  const goldenApiHasSearch =
    /@app\.post\(\s*["']\/v1\/gdb\/search["']/.test(goldenApiContent) &&
    /class\s+GDBSearchRequest\s*\(BaseModel\):[\s\S]*?rephrased_query:\s*str[\s\S]*?crop:\s*str[\s\S]*?state:\s*str/.test(
      goldenApiContent
    );

  record(
    'AI-Golden-API',
    'GDB Agent <-> Golden API (/v1/gdb/search)',
    agentUsesGoldenApi && goldenApiHasSearch ? 'PASS' : 'FAIL',
    agentUsesGoldenApi && goldenApiHasSearch
      ? 'Verified schema parity: rephrased_query, crop, state synchronized between gdb_agent.py and golden_api.py'
      : 'Contract mismatch between gdb_agent.py and golden_api.py'
  );

  const hasGoldenV2AndDup =
    /@app\.post\(\s*["']\/v1\/gdb\/check-pending-duplicate["']/.test(goldenApiContent) &&
    /@app\.post\(\s*["']\/v2\/gdb\/search["']/.test(goldenApiContent) &&
    /@app\.post\(\s*["']\/v2\/gdb\/search-combined["']/.test(goldenApiContent) &&
    /@app\.get\(\s*["']\/health["']\)/.test(goldenApiContent);

  record(
    'AI-Golden-API',
    'Golden API V2 & Pending Duplicate Endpoints',
    hasGoldenV2AndDup ? 'PASS' : 'FAIL',
    hasGoldenV2AndDup
      ? 'Verified /health, /v1/gdb/check-pending-duplicate, /v2/gdb/search, and /v2/gdb/search-combined'
      : 'Missing V2 or pending-duplicate endpoints in golden_api.py'
  );

  // ─── 3. Legacy + Containerized FastMCP Server Signatures ───
  const gdContent = readFile(path.join(mcpDir, 'gd.py'));
  const hasGdMcpTool = /async\s+def\s+get_context_from_golden_dataset\s*\([^)]*query[^)]*state_code[^)]*crop[^)]*\)/.test(
    gdContent
  );
  record(
    'AI-MCP-Signature',
    'Legacy Golden Dataset MCP (gd.py)',
    hasGdMcpTool ? 'PASS' : 'FAIL',
    hasGdMcpTool
      ? 'Verified get_context_from_golden_dataset(query, state_code, crop) in mcp/gd.py'
      : 'Missing expected signature in mcp/gd.py'
  );

  // Weather MCP (Legacy + Containerized IMD Weather MCP)
  const weatherContent = readFile(path.join(mcpDir, 'weather.py'));
  const hasWeatherForecast = /async\s+def\s+get_weather_forecast\s*\([^)]*lat[^)]*lon[^)]*\)/.test(weatherContent);
  const hasCurrentWeather = /async\s+def\s+get_current_weather\s*\([^)]*lat[^)]*lon[^)]*\)/.test(weatherContent);
  record(
    'AI-MCP-Signature',
    'Legacy Weather MCP Tools (weather.py)',
    hasWeatherForecast && hasCurrentWeather ? 'PASS' : 'FAIL',
    hasWeatherForecast && hasCurrentWeather
      ? 'Verified get_weather_forecast & get_current_weather with lat/lon parameters'
      : 'Missing expected lat/lon signatures in mcp/weather.py'
  );

  const imdWeatherMcp = readFile(path.join(mcpContainersDir, 'imd_weather/mcp_app.py'));
  const hasImdTool = /async\s+def\s+imd_weather\s*\([\s\S]*?latitude:\s*float[\s\S]*?longitude:\s*float[\s\S]*?data_type:\s*str/.test(
    imdWeatherMcp
  );
  record(
    'AI-MCP-Signature',
    'Containerized IMD Weather MCP (imd_weather)',
    hasImdTool ? 'PASS' : 'FAIL',
    hasImdTool
      ? 'Verified imd_weather(latitude, longitude, data_type) tool in mcp_containers/imd_weather/mcp_app.py'
      : 'Missing imd_weather tool signature in mcp_containers/imd_weather/mcp_app.py'
  );

  // Market & Agmarknet MCPs
  const marketContent = readFile(path.join(mcpDir, 'market_mcp.py'));
  const hasApmcList = /async\s+def\s+get_apmc_list_from_enam\s*\([^)]*state_name[^)]*\)/.test(marketContent);
  const hasTradeData = /async\s+def\s+get_trade_data_list\s*\([^)]*state_name[^)]*apmc_name[^)]*\)/.test(marketContent);
  record(
    'AI-MCP-Signature',
    'Market / eNAM MCP Tools (market_mcp.py)',
    hasApmcList && hasTradeData ? 'PASS' : 'FAIL',
    hasApmcList && hasTradeData
      ? 'Verified get_apmc_list_from_enam and get_trade_data_list signatures'
      : 'Signature mismatch in mcp/market_mcp.py'
  );

  const agmarknetContent = readFile(path.join(mcpContainersDir, 'agmarknet-mcp/server_agmarknet.py'));
  const hasAgmarknetTools =
    /async\s+def\s+get_dashboard_data/.test(agmarknetContent) &&
    /async\s+def\s+marketwise_price_arrival/.test(agmarknetContent);
  record(
    'AI-MCP-Signature',
    'Containerized Agmarknet MCP (agmarknet-mcp)',
    hasAgmarknetTools ? 'PASS' : 'FAIL',
    hasAgmarknetTools
      ? 'Verified get_dashboard_data & marketwise_price_arrival in server_agmarknet.py'
      : 'Missing expected tools in agmarknet-mcp/server_agmarknet.py'
  );

  const otherMarketsContent = readFile(path.join(mcpDir, 'other_markets/server.py'));
  const hasOtherMarketsTools = /async\s+def\s+get_crop_variety/.test(otherMarketsContent);
  record(
    'AI-MCP-Signature',
    'Other Markets Unified MCP (other_markets/server.py)',
    hasOtherMarketsTools ? 'PASS' : 'FAIL',
    hasOtherMarketsTools
      ? 'Verified crop variety & mandi market tools in mcp/other_markets/server.py'
      : 'Missing tools in mcp/other_markets/server.py'
  );

  // PoP & PoP v2 MCPs
  const popContent = readFile(path.join(mcpDir, 'pop.py'));
  const hasPopContext = /async\s+def\s+get_context_from_package_of_practices\s*\([^)]*query[^)]*state_code[^)]*\)/.test(
    popContent
  );
  const hasReviewerUpload = /async\s+def\s+upload_question_to_reviewer_system\s*\([^)]*question[^)]*state_name[^)]*crop[^)]*details[^)]*\)/.test(
    popContent
  );
  record(
    'AI-MCP-Signature',
    'Legacy PoP & Reviewer Upload MCP (pop.py)',
    hasPopContext && hasReviewerUpload ? 'PASS' : 'FAIL',
    hasPopContext && hasReviewerUpload
      ? 'Verified PoP context retriever and upload_question_to_reviewer_system'
      : 'Missing signatures in mcp/pop.py'
  );

  const popV2Content = readFile(path.join(mcpContainersDir, 'pop_v2/mcp_app.py'));
  const hasPopV2Tools =
    /async\s+def\s+get_pop_states_and_crops/.test(popV2Content) &&
    /async\s+def\s+get_context_from_package_of_practices\s*\([\s\S]*?query:\s*str[\s\S]*?state:\s*str[\s\S]*?crop:\s*str/.test(
      popV2Content
    );
  record(
    'AI-MCP-Signature',
    'Containerized PoP v2 MCP (pop_v2)',
    hasPopV2Tools ? 'PASS' : 'FAIL',
    hasPopV2Tools
      ? 'Verified get_pop_states_and_crops & get_context_from_package_of_practices(query, state, crop)'
      : 'Missing expected tools in mcp_containers/pop_v2/mcp_app.py'
  );

  // Reviewer System, Soil Health, FAQ & Review Search MCPs
  const reviewerMcpContent = readFile(path.join(mcpContainersDir, 'reviewer_system/reviewer_mcp.py'));
  const hasReviewerMcp =
    /async\s+def\s+upload_question_to_reviewer_system/.test(reviewerMcpContent) &&
    /async\s+def\s+get_context_from_reviewer_dataset/.test(reviewerMcpContent);
  record(
    'AI-MCP-Signature',
    'Containerized Reviewer System MCP',
    hasReviewerMcp ? 'PASS' : 'FAIL',
    hasReviewerMcp
      ? 'Verified upload_question_to_reviewer_system & get_context_from_reviewer_dataset'
      : 'Missing expected tools in reviewer_system/reviewer_mcp.py'
  );

  const soilMcpContent = readFile(path.join(mcpContainersDir, 'soil-health-mcp/server.py'));
  const hasSoilMcp = /async\s+def\s+soilhealth_get_fertilizer_recommendations/.test(soilMcpContent);
  record(
    'AI-MCP-Signature',
    'Containerized Soil Health MCP',
    hasSoilMcp ? 'PASS' : 'FAIL',
    hasSoilMcp
      ? 'Verified soilhealth_get_fertilizer_recommendations in soil-health-mcp/server.py'
      : 'Missing expected tool in soil-health-mcp/server.py'
  );

  const faqMcpContent = readFile(path.join(mcpContainersDir, 'faq/faq.py'));
  const reviewSearchContent = readFile(path.join(mcpContainersDir, 'review-search-mcp/review_search_mcp.py'));
  const hasFaqAndReviewSearch =
    /async\s+def\s+search_faq/.test(faqMcpContent) &&
    /async\s+def\s+search_agricultural_reviews/.test(reviewSearchContent);
  record(
    'AI-MCP-Signature',
    'Containerized FAQ & Review Search MCPs',
    hasFaqAndReviewSearch ? 'PASS' : 'FAIL',
    hasFaqAndReviewSearch
      ? 'Verified search_faq and search_agricultural_reviews signatures'
      : 'Missing expected tools in faq.py or review_search_mcp.py'
  );

  // ─── 4. MiniMax Model & MCP URL Wire Mapping (config.py) ───
  const configFile = path.join(aiAgentsDir, 'config.py');
  const configContent = readFile(configFile);

  const hasMiniMaxFactory =
    /def\s+get_minimax_chat_model\s*\(/.test(configContent) &&
    /MINIMAX_BASE_URL/.test(configContent) &&
    /MINIMAX_MODEL/.test(configContent) &&
    /GOLDEN_API_URL/.test(configContent);
  record(
    'AI-Config-Wire',
    'MiniMax Chat Model Factory & GOLDEN_API_URL (#1604)',
    hasMiniMaxFactory ? 'PASS' : 'FAIL',
    hasMiniMaxFactory
      ? 'Verified get_minimax_chat_model(), MINIMAX_BASE_URL, MINIMAX_MODEL, and GOLDEN_API_URL in config.py'
      : 'Missing MiniMax or GOLDEN_API_URL wiring in ai/ajrasakha/agents/config.py'
  );

  const expectedMcpEndpoints = [
    'gdb',
    'weather',
    'soil',
    'enam',
    'agmarknet',
    'reviewer',
    'location',
    'schemes',
    'faq_video',
    'chemical_checker',
    'daily_price',
  ];

  for (const ep of expectedMcpEndpoints) {
    const hasEndpoint = new RegExp(`["']${ep}["']\\s*:\\s*f?["']http`).test(configContent);
    record(
      'AI-MCP-Wire',
      `MCP Config: ${ep}`,
      hasEndpoint ? 'PASS' : 'FAIL',
      hasEndpoint
        ? 'Configured network route in MCP_URLS dictionary'
        : `Missing network endpoint in config.py for ${ep}`
    );
  }
}
