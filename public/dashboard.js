const h = Vue.h;
const heading = (tag, text, className) => h(tag, { class: className }, text);
const timeline = (label, text, className) => h('div', { class: className }, [
  heading('h4', label, 'font-semibold italic'), text,
]);

function renderItem(item, itemIndex) {
  return h('div', { key: itemIndex, class: 'rounded-lg shadow-md p-6' }, [
    heading('h3', item.item, 'text-4xl font-bold text-gray-800 mb-2 text-center'),
    h('div', { class: 'mb-8' }, [
      h('div', { class: 'px-2 py-3 text-gray-800 font-semibold text-center' }, [
        h('span', { class: 'p-2 font-bold' }, 'ETA:'), ' ', item.eta.eta,
      ]),
    ]),
    h('div', { class: 'mb-8' }, [
      heading('h3', 'Future Timelines:', 'text-3xl text-gray-600 text-center my-4'),
      h('div', { class: 'flex flex-col md:flex-row gap-4 mb-4' }, [
        timeline('Optimistic:', item.futureTimelines.optimistic, 'p-4 bg-yellow-300'),
        timeline('Realistic:', item.futureTimelines.realistic, 'p-4'),
        timeline('Pessimistic:', item.futureTimelines.pessimistic, 'p-4 bg-black text-white'),
      ]),
      item.futureTimelines.wildcard ? h('div', { class: 'basis-1 py-3 px-2 text-center text-white bg-red-400' }, [
        heading('h4', 'Wildcard Event:', 'font-semibold italic text-2xl text-center'), item.futureTimelines.wildcard,
      ]) : null,
    ]),
    h('div', { class: 'mb-8' }, [
      heading('h3', 'Historical Analogy:', 'text-3xl text-gray-600 text-center mt-4'),
      h('div', { class: 'mb-4' }, [heading('h4', item.analogy.event, 'font-bold text-center')]),
      h('div', { class: 'flex flex-col md:flex-row gap-4' }, [
        h('div', {}, [heading('h4', 'Similarity:', 'font-bold'), item.analogy.similarity]),
        h('div', {}, [heading('h4', 'Lesson:', 'font-bold'), item.analogy.lesson]),
      ]),
    ]),
    h('div', { class: 'mb-8' }, [
      heading('h3', 'Stakeholders:', 'text-3xl text-gray-600 text-center my-4'),
      h('div', { class: 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4' }, item.stakeholders.map((stakeholder, index) =>
        h('div', { key: index }, [
          heading('h4', stakeholder.name + ':', 'font-bold'), ' ',
          h('span', { class: 'italic' }, stakeholder.role), h('div', {}, '-'), h('p', {}, stakeholder.description),
        ]))),
    ]),
    h('div', { class: 'bg-black p-8 pt-4' }, [
      heading('h3', 'Innovation - Moonshot Idea:', 'text-3xl text-gray-50 text-center font-bold mb-4'),
      h('p', { class: 'mb-1 text-gray-50' }, item.innovation.idea),
      h('p', { class: 'mb-1 text-gray-50' }, [h('strong', {}, 'Potential Impact:'), ' ', item.innovation.potential]),
      h('p', { class: 'text-gray-50' }, [h('strong', {}, 'Challenges:'), ' ', item.innovation.challenges]),
    ]),
  ]);
}

function renderDashboard() {
  return h('div', {}, [
    h('div', { class: 'mb-4' }, [
      h('button', { type: 'button', onClick: this.loadData, disabled: this.loading }, 'Refresh saved progress'),
      this.scenarios.length ? h('a', { href: '/api/scenarios/export', download: '', class: 'ml-4' }, 'Download structured checkpoint') : null,
    ]),
    this.loading ? h('p', { role: 'status' }, 'Loading saved progress…') : null,
    this.status && this.status.isGenerating ? h('p', { role: 'status' }, 'Generation is in progress. Refresh to see the latest completed items.') : null,
    this.status && this.status.hasError ? h('div', { role: 'alert', class: 'mb-4' }, [
      h('strong', {}, 'Saved progress needs attention:'), ' ', Vue.toDisplayString(this.status.error || 'The batch stopped before it completed.'),
    ]) : null,
    this.error ? h('div', { role: 'alert', class: 'bg-red-100 border border-red-400 text-red-700 px-4 py-3 rounded relative mb-4' }, [
      h('strong', { class: 'font-bold' }, 'Error:'), h('span', { class: 'block sm:inline' }, this.error),
    ]) : null,
    this.scenarios.length === 0 && !this.error && !this.loading ? h('div', { class: 'text-center text-gray-500' },
      'No saved scenarios yet. Start a deliberate generation, then refresh its saved progress here.') : null,
    h('div', { class: 'grid grid-cols-1 gap-8' }, this.scenarios.map((scenario, index) =>
      h('div', { key: index, class: 'bg-white rounded-lg shadow-md p-6' }, [
        heading('h2', scenario.scenario.title, 'text-4xl font-bold text-red-600 mb-3 text-center'),
        h('p', { class: 'text-gray-700 mb-4 text-center' }, Vue.toDisplayString(scenario.scenario.description)),
        h('div', { class: 'grid grid-cols-1 gap-6' }, scenario.items.map(renderItem)),
      ]))),
  ]);
}

const recordOfStrings = (value, fields) => value && typeof value === 'object'
      && !Array.isArray(value) && fields.every((field) => typeof value[field] === 'string');
    const validItem = (item) => recordOfStrings(item, ['item'])
      && recordOfStrings(item.eta, ['eta'])
      && recordOfStrings(item.analogy, ['event', 'similarity', 'lesson'])
      && recordOfStrings(item.innovation, ['idea', 'potential', 'challenges'])
      && recordOfStrings(item.futureTimelines, ['optimistic', 'realistic', 'pessimistic'])
      && (!('wildcard' in item.futureTimelines) || typeof item.futureTimelines.wildcard === 'string')
      && Array.isArray(item.stakeholders)
      && item.stakeholders.every((stakeholder) => recordOfStrings(stakeholder, ['name', 'role', 'description']));

    const app = Vue.createApp({
  render: renderDashboard,
      data() {
        return {
          scenarios: [], // This will hold the data from your Node.js script
          error: null,
          status: null,
          loading: false,
        };
      },
      mounted() {
        return this.loadData();
      },
      methods: {
        async loadData() {
          this.loading = true;
          this.error = null;
          this.status = null;
          let scenariosLoaded = false;
          try {
            const response = await fetch('/api/scenarios');
            if (!response.ok) throw new Error('Scenario request failed');
            const scenarios = await response.json();
            if (!Array.isArray(scenarios) || scenarios.some((entry) =>
              !entry || typeof entry !== 'object' || !entry.scenario
              || typeof entry.scenario.title !== 'string' || !Array.isArray(entry.items)
              || !entry.items.every(validItem))) {
              throw new Error('Invalid scenario response');
            }
            this.scenarios = scenarios;
            scenariosLoaded = true;
            const statusResponse = await fetch('/api/status');
            if (!statusResponse.ok) throw new Error('Status request failed');
            const status = await statusResponse.json();
            if (typeof status.isGenerating !== 'boolean' || typeof status.hasError !== 'boolean') {
              throw new Error('Invalid status response');
            }
            this.status = status;
          } catch (error) {
            console.error('Error loading saved progress:', error);
            this.error = scenariosLoaded
              ? 'Saved scenarios loaded, but generation status is unavailable. Refresh before treating the batch as complete.'
              : 'Failed to load saved scenarios. Check the server and refresh before starting another generation.';
          } finally {
            this.loading = false;
          }
        },
      },
    });
    app.mount('#app');
