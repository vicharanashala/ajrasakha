FROM jenkins/jenkins:lts-jdk21

USER root

# Core OS tools + Node.js 22.x
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ca-certificates \
    gnupg \
    git \
    build-essential \
    && curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && npm install -g pnpm@10.4.1 \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# Install uv for fast Python 3.12 + isolated CI venv provisioning
COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /usr/local/bin/

ENV UV_PYTHON_INSTALL_DIR=/opt/uv-python \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    PYTHON_BIN=/opt/ajrasakha-venv/bin/python \
    GDB_DRAFT_PYTHON_BIN=/opt/gdb-draft-venv/bin/python \
    CASC_JENKINS_CONFIG=/usr/share/jenkins/ref/casc.yaml \
    JAVA_OPTS="-Djenkins.install.runSetupWizard=false -Dhudson.plugins.git.GitSCM.ALLOW_LOCAL_CHECKOUT=true"

# Provision Python 3.12 + pre-cached test dependencies for Layer 1, 2 & 3
RUN uv python install 3.12 \
    && uv venv --python 3.12 /opt/ajrasakha-venv \
    && uv pip install --python /opt/ajrasakha-venv/bin/python \
       pytest \
       pytest-asyncio \
       pytest-mock \
       fastapi \
       pydantic \
       httpx \
       httpx2 \
       python-dotenv \
       pymongo \
       motor \
       "mcp>=1.26.0,<2.0" \
       "fastmcp>=3.1.1" \
       uvicorn \
       requests \
       aiohttp \
       pypdf \
       wordfreq \
       socksio \
       python-dateutil \
       rapidfuzz \
       unicodedataplus \
       langgraph \
       langchain \
       langchain-core \
       langchain-openai \
       langchain-anthropic \
       langchain-mcp-adapters \
       anthropic \
       google-cloud-storage \
       yagmail

# gdb-draft needs mcp 2.x, which conflicts with the mcp<2.0 pin above, so it gets its own venv.
# Keep in sync with gdb-draft/requirements.txt (outside this build context).
RUN uv venv --python 3.12 /opt/gdb-draft-venv \
    && uv pip install --python /opt/gdb-draft-venv/bin/python \
       pytest \
       pytest-asyncio \
       pytest-mock \
       fastapi \
       uvicorn \
       requests \
       httpx \
       httpx2 \
       python-dotenv \
       pydantic \
       pypdf \
       "mcp>=2.0" \
       pymongo

# Pre-install Playwright Chromium + system deps for Layer 1 APIs UI tests
RUN npx --yes playwright@1.65.0 install --with-deps chromium \
    && chown -R jenkins:jenkins /opt/ajrasakha-venv /opt/gdb-draft-venv /opt/uv-python /ms-playwright

# Pre-install Jenkins plugins + JCasC config + HTML Publisher CSP policy
COPY plugins.txt /usr/share/jenkins/ref/plugins.txt
RUN jenkins-plugin-cli --plugin-file /usr/share/jenkins/ref/plugins.txt
COPY casc.yaml /usr/share/jenkins/ref/casc.yaml
COPY init.groovy.d/relax-csp.groovy /usr/share/jenkins/ref/init.groovy.d/relax-csp.groovy

# Allow git to read host-mounted /repo-origin safely
RUN git config --system --add safe.directory '*'

USER jenkins
