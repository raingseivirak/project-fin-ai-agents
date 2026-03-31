import { PortfolioSummary }  from '@/components/charts/portfolio-summary';
import { PendingActions }    from '@/components/ui/pending-actions';
import { AgentActivityFeed } from '@/components/feed/agent-activity-feed';
import { MarketPhaseBar }    from '@/components/ui/market-phase-bar';
import { AlertBanner }       from '@/components/ui/alert-banner';

export default function DashboardPage() {
  return (
    <div className="space-y-6">
      <MarketPhaseBar />
      <AlertBanner />

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Main content — 2/3 */}
        <div className="xl:col-span-2 space-y-6">
          <PortfolioSummary />
          <PendingActions />
        </div>

        {/* Agent feed — 1/3 */}
        <div className="xl:col-span-1">
          <AgentActivityFeed />
        </div>
      </div>
    </div>
  );
}
