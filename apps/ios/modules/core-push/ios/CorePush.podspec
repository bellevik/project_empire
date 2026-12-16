Pod::Spec.new do |s|
  s.name           = 'CorePush'
  s.version        = '0.1.0'
  s.summary        = 'APNs registration and exact-action notification taps for Empire'
  s.homepage       = 'https://github.com/bellevik/project_empire'
  s.license        = { :type => 'Proprietary' }
  s.author         = 'Project Empire'
  s.platform       = :ios, '16.4'
  s.source         = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files   = '**/*.swift'
end
