import hudson.security.FullControlOnceLoggedInAuthorizationStrategy
import hudson.security.HudsonPrivateSecurityRealm
import jenkins.model.Jenkins

// Intentionally weak lab credential: leaked via the DMZ jump host notes.
def instance = Jenkins.getInstance()
def realm = new HudsonPrivateSecurityRealm(false)
try {
    realm.createAccount("admin", "Jenkins@2024")
} catch (Exception ignored) {
    // The account already exists on a container restart.
}
instance.setSecurityRealm(realm)
def strategy = new FullControlOnceLoggedInAuthorizationStrategy()
strategy.setAllowAnonymousRead(false)
instance.setAuthorizationStrategy(strategy)
instance.save()
